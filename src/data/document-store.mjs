import fs from "node:fs/promises";
import path from "node:path";

import { parseFrontmatter } from "./frontmatter.mjs";

const DEFAULT_REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../..");

function passageChunks(body, maximumCharacters = 2_400) {
  const lines = body.split("\n");
  const chunks = [];
  let startLine = 1;
  let current = [];
  let currentLength = 0;

  function flush(endLine) {
    const text = current.join("\n").trim();
    if (text.length >= 30) chunks.push({ text, startLine, endLine });
    current = [];
    currentLength = 0;
    startLine = endLine + 1;
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;
    const wouldOverflow = currentLength > 0 && currentLength + line.length + 1 > maximumCharacters;
    const paragraphBreak = line.trim() === "" && currentLength >= 120;
    if (wouldOverflow || paragraphBreak) flush(lineNumber - 1);
    if (line.trim() === "" && current.length === 0) {
      startLine = lineNumber + 1;
      continue;
    }
    current.push(line);
    currentLength += line.length + 1;
  }
  if (current.length > 0) flush(lines.length);
  return chunks;
}

export class DocumentStore {
  constructor({ inventory, repositoryRoot = DEFAULT_REPOSITORY_ROOT }) {
    this.inventory = inventory;
    this.repositoryRoot = path.resolve(repositoryRoot);
    this.cache = new Map();
    this.readCount = 0;
  }

  load(documentOrId) {
    const document =
      typeof documentOrId === "string" ? this.inventory.byId.get(documentOrId) : documentOrId;
    if (!document) throw new Error(`Unknown document: ${documentOrId}`);
    if (!this.cache.has(document.id)) this.cache.set(document.id, this.#read(document));
    return this.cache.get(document.id);
  }

  async #read(document) {
    const absolutePath = path.resolve(this.repositoryRoot, document.relativePath);
    if (!absolutePath.startsWith(`${this.repositoryRoot}${path.sep}`)) {
      throw new Error(`Document path escapes repository root: ${document.relativePath}`);
    }
    const source = await fs.readFile(absolutePath, "utf8");
    this.readCount += 1;
    const { body, bodyStartLine } = parseFrontmatter(source);
    const passages = passageChunks(body).map((passage, index) => ({
      ...passage,
      id: `${document.id}:${index + 1}`,
      documentId: document.id,
      sourceLocator: `${document.relativePath}#L${bodyStartLine + passage.startLine - 1}`,
      startLine: bodyStartLine + passage.startLine - 1,
      endLine: bodyStartLine + passage.endLine - 1,
    }));
    return Object.freeze({ document, body, bodyStartLine, passages: Object.freeze(passages) });
  }
}
