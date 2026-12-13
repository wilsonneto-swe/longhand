// Redis commands, one per line, as typed in a Redis console tab: the command name, quoted
// strings, numbers and comments (# or //) are highlighted; command names complete.
import { StreamLanguage } from '@codemirror/language';
import { autocompletion } from '@codemirror/autocomplete';

export const REDIS_COMMANDS = (
  'APPEND AUTH BITCOUNT BITFIELD BITOP BITPOS BLMOVE BLPOP BRPOP BZPOPMAX BZPOPMIN CLIENT CONFIG COPY DBSIZE DECR DECRBY DEL DUMP ECHO EVAL EVALSHA EXISTS ' +
  'EXPIRE EXPIREAT EXPIRETIME FLUSHALL FLUSHDB GEOADD GEODIST GEOHASH GEOPOS GEOSEARCH GET GETBIT GETDEL GETEX GETRANGE GETSET HDEL HEXISTS HGET HGETALL ' +
  'HINCRBY HINCRBYFLOAT HKEYS HLEN HMGET HMSET HRANDFIELD HSCAN HSET HSETNX HSTRLEN HVALS INCR INCRBY INCRBYFLOAT INFO JSON.ARRAPPEND JSON.DEL JSON.GET ' +
  'JSON.MGET JSON.NUMINCRBY JSON.OBJKEYS JSON.SET JSON.TYPE KEYS LASTSAVE LINDEX LINSERT LLEN LMOVE LMPOP LPOP LPOS LPUSH LPUSHX LRANGE LREM LSET LTRIM ' +
  'MEMORY MGET MOVE MSET MSETNX OBJECT PERSIST PEXPIRE PEXPIREAT PFADD PFCOUNT PFMERGE PING PSETEX PTTL PUBLISH PUBSUB RANDOMKEY RENAME RENAMENX RPOP ' +
  'RPOPLPUSH RPUSH RPUSHX SADD SCAN SCARD SCRIPT SDIFF SDIFFSTORE SELECT SET SETBIT SETEX SETNX SETRANGE SINTER SINTERCARD SINTERSTORE SISMEMBER SLOWLOG ' +
  'SMEMBERS SMISMEMBER SMOVE SORT SPOP SRANDMEMBER SREM SSCAN STRLEN SUNION SUNIONSTORE SWAPDB TIME TOUCH TTL TYPE UNLINK WAIT XACK XADD XAUTOCLAIM XCLAIM ' +
  'XDEL XGROUP XINFO XLEN XPENDING XRANGE XREAD XREADGROUP XREVRANGE XTRIM ZADD ZCARD ZCOUNT ZDIFF ZINCRBY ZINTER ZINTERSTORE ZLEXCOUNT ZMSCORE ZPOPMAX ' +
  'ZPOPMIN ZRANDMEMBER ZRANGE ZRANGEBYLEX ZRANGEBYSCORE ZRANGESTORE ZRANK ZREM ZREMRANGEBYLEX ZREMRANGEBYRANK ZREMRANGEBYSCORE ZREVRANGE ZREVRANK ZSCAN ZSCORE ZUNION ZUNIONSTORE'
).split(' ');

export const redisLanguage = StreamLanguage.define({
  name: 'redis',
  startState: () => ({ first: true }),
  token(stream, state) {
    if (stream.sol()) state.first = true;
    if (stream.eatSpace()) return null;
    if (stream.match(/^(#|\/\/).*/)) return 'comment';
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/) || stream.match(/^'[^']*'?/)) {
      state.first = false;
      return 'string';
    }
    if (state.first && stream.match(/^[A-Za-z][\w.|-]*/)) {
      state.first = false;
      return 'keyword';
    }
    state.first = false;
    if (stream.match(/^-?\d+(\.\d+)?(?=\s|$)/)) return 'number';
    stream.match(/^\S+/);
    return 'variableName';
  },
  languageData: { commentTokens: { line: '#' } },
});

/** Complete command names at the start of a line. */
function completeCommands(context) {
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  const m = /^\s*([A-Za-z.]*)$/.exec(before);
  if (!m || (!m[1] && !context.explicit)) return null;
  return {
    from: context.pos - m[1].length,
    options: REDIS_COMMANDS.map((label) => ({ label, type: 'keyword' })),
    validFor: /^[A-Za-z.]*$/,
  };
}

export const redisSupport = () => [redisLanguage, autocompletion({ override: [completeCommands] })];
