// Replaces @excalidraw/mermaid-to-excalidraw (see "overrides" in package.json), so a second copy of Mermaid and its
// dependencies is neither installed nor bundled into the drawing editor. Excalidraw imports this lazily and catches
// the rejection: its Mermaid dialog shows the message, and pasted Mermaid text goes in as plain text. Mermaid
// diagrams render in the Markdown preview instead. It must not throw on import.
export async function parseMermaidToExcalidraw() {
  throw new Error('Mermaid import is not available in the drawing editor: preview the diagram in a Markdown file.');
}
