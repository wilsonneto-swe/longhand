// .http / .rest files (the httpyac syntax, which common HTTP client formats share): highlighting,
// and a quick scan of where the requests are (for the "Send Request" links and navigation).
//
//   @host = https://api.example.com          variable
//   ### Get the user                         a request starts (its title)
//   # @name user                             metadata
//   GET {{host}}/users/1 HTTP/1.1            request line
//   Accept: application/json                 headers
//                                            blank line, then the body
//   { "name": "Ada" }
//   ?? status == 200                         assertion
import { StreamLanguage } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

const METHODS = 'GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT|GRAPHQL|GRPC|WS|WSS|SSE|EVENTSOURCE|MQTT|AMQP|RPC|PROPFIND|PROPPATCH|MKCOL|COPY|MOVE|LOCK|UNLOCK|SEARCH';
const METHOD_LINE = new RegExp(`^\\s*(${METHODS})\\s+\\S`);
const URL_LINE = /^\s*(https?:\/\/|wss?:\/\/|\{\{[^}]+\}\}[/:?])/i;
const SEPARATOR = /^\s*###/;
const COMMENT = /^\s*(#|\/\/)/;
const VARIABLE_DEFINITION = /^\s*@[\w.-]+\s*=/;
const SCRIPT_START = /^\s*\{\{(\+|@)?[\w:-]*\s*$/;
const SCRIPT_END = /^\s*\}\}\s*$/;

export const isRequestLine = (text) => METHOD_LINE.test(text) || URL_LINE.test(text);

/**
 * The requests of a .http document: [{ line, method, url, title, name }], 1-based lines. The
 * first request line of each region (between ### separators) counts, as httpyac reads it.
 */
export function scanRequests(doc) {
  const requests = [];
  let region = { title: '', name: null, seen: false };
  let inScript = false;
  for (let n = 1; n <= doc.lines; n++) {
    const text = doc.line(n).text;
    if (SEPARATOR.test(text)) {
      region = { title: text.replace(/^\s*###\s*/, '').trim(), name: null, seen: false };
      inScript = false;
      continue;
    }
    if (inScript) {
      if (SCRIPT_END.test(text)) inScript = false;
      continue;
    }
    if (SCRIPT_START.test(text)) {
      inScript = true;
      continue;
    }
    if (region.seen) continue;
    const meta = /^\s*(?:#|\/\/)\s*@name\s+(\S+)/.exec(text);
    if (meta) region.name = meta[1];
    if (COMMENT.test(text) || VARIABLE_DEFINITION.test(text) || !text.trim()) continue;
    if (isRequestLine(text)) {
      const match = new RegExp(`^\\s*(?:(${METHODS})\\s+)?(\\S+)`).exec(text);
      requests.push({ line: n, method: match?.[1] || 'GET', url: match?.[2] || text.trim(), title: region.title, name: region.name });
      region.seen = true;
    }
  }
  return requests;
}

function rest(stream, stop = /\{\{/) {
  while (!stream.eol()) {
    if (stream.match(stop, false)) break;
    stream.next();
  }
}

const parser = {
  name: 'http',
  startState: () => ({ section: 'start', inScript: false, kind: null }),
  copyState: (s) => ({ ...s }),
  // An empty line ends the headers: the body follows.
  blankLine(state) {
    if (state.section === 'headers' && !state.inScript) state.section = 'body';
  },
  token(stream, state) {
    if (stream.sol()) {
      const line = stream.string;
      state.kind = null;
      if (SEPARATOR.test(line)) {
        stream.skipToEnd();
        state.section = 'start';
        state.inScript = false;
        return 'separator';
      }
      if (state.inScript) {
        if (SCRIPT_END.test(line)) state.inScript = false;
        stream.skipToEnd();
        return SCRIPT_END.test(line) ? 'scriptMark' : 'script';
      }
      if (SCRIPT_START.test(line)) {
        state.inScript = true;
        stream.skipToEnd();
        return 'scriptMark';
      }
      if (COMMENT.test(line)) {
        if (/^\s*(#|\/\/)\s*@[\w-]+/.test(line)) {
          state.kind = 'meta';
          stream.match(/^\s*(#|\/\/)\s*/);
          return 'comment';
        }
        stream.skipToEnd();
        return 'comment';
      }
      if (/^\s*\?\?/.test(line)) {
        state.kind = 'assert';
        stream.match(/^\s*\?\?/);
        return 'assert';
      }
      if (state.section === 'start') {
        if (VARIABLE_DEFINITION.test(line)) {
          state.kind = 'definition';
          stream.match(/^\s*@[\w.-]+/);
          return 'varDef';
        }
        if (isRequestLine(line)) {
          state.section = 'headers';
          state.kind = 'request';
          if (METHOD_LINE.test(line)) {
            stream.match(/^\s*\S+/);
            return 'method';
          }
        }
      } else if (state.section === 'headers') {
        if (!line.trim()) {
          state.section = 'body';
          stream.skipToEnd();
          return null;
        }
        if (/^\s*[?&]/.test(line)) state.kind = 'request';
        else if (/^\s*[\w!#$%&'*+.^`|~-]+\s*:/.test(line)) {
          state.kind = 'header';
          stream.match(/^\s*[^:\s]+/);
          return 'headerName';
        }
      } else if (state.section === 'body') {
        if (/^\s*<@?\s/.test(line)) {
          stream.skipToEnd();
          return 'fileImport';
        }
        state.kind = 'body';
      }
    }

    if (stream.match(/^\{\{.*?\}\}/)) return 'templateVariable';
    switch (state.kind) {
      case 'meta':
        if (stream.match(/^@[\w-]+/)) return 'metaName';
        rest(stream);
        return 'metaValue';
      case 'definition':
        if (stream.match(/^\s*=\s*/)) return 'operator';
        rest(stream);
        return 'string';
      case 'request':
        if (stream.match(/^\s+HTTP\/[\d.]+\s*$/)) return 'httpVersion';
        if (stream.eatSpace()) return null;
        rest(stream, /\{\{|\s+HTTP\/[\d.]+\s*$/);
        return 'url';
      case 'header':
        if (stream.match(/^\s*:\s*/)) return 'punctuation';
        rest(stream);
        return 'string';
      case 'assert':
        rest(stream);
        return 'assertion';
      case 'body':
        if (stream.eatSpace()) return null;
        if (stream.match(/^"(?:[^"\\]|\\.)*"(?=\s*:)/)) return 'property';
        if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return 'string';
        if (stream.match(/^-?\d+(\.\d+)?([eE][+-]?\d+)?\b/)) return 'number';
        if (stream.match(/^(true|false)\b/)) return 'bool';
        if (stream.match(/^null\b/)) return 'null';
        if (stream.match(/^[{}[\],:]/)) return 'punctuation';
        stream.next();
        return null;
      default:
        stream.next();
        return null;
    }
  },
  tokenTable: {
    separator: t.heading,
    comment: t.lineComment,
    metaName: t.annotation,
    metaValue: t.labelName,
    varDef: t.definition(t.variableName),
    // Not "variable": StreamLanguage resolves its legacy names (variable, def, header...) itself.
    templateVariable: t.special(t.variableName),
    operator: t.operator,
    method: t.controlKeyword,
    url: t.url,
    httpVersion: t.meta,
    headerName: t.propertyName,
    string: t.string,
    assert: t.controlKeyword,
    assertion: t.string,
    script: t.content,
    scriptMark: t.brace,
    fileImport: t.meta,
    property: t.propertyName,
    number: t.number,
    bool: t.bool,
    null: t.null,
    punctuation: t.punctuation,
  },
  languageData: { commentTokens: { line: '#' } },
};

export const httpLanguage = StreamLanguage.define(parser);
