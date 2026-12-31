import { decoded } from '../documents/extract.js';

export interface XmlNode {
  /** Without what is before the colon. */
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const mostDepth = 200;

/** Reads XML as Office writes it. It opens nothing that the file points to. */
export function readXml(text: string): XmlNode {
  const root: XmlNode = { name: '', attrs: {}, children: [], text: '' };
  const open = [root];
  for (const [, end, name, rest, closed, words] of text.matchAll(
    /<!--[\s\S]*?-->|<[?!][^>]*>|<(\/?)([\w.:-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g,
  )) {
    if (words !== undefined) open.at(-1)!.text += decoded(words);
    else if (name === undefined) continue;
    else if (end) {
      if (open.length > 1) open.pop();
    } else {
      const attrs: Record<string, string> = {};
      for (const [, key, double, single] of rest!.matchAll(
        /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      )) {
        attrs[key!] = decoded(double ?? single ?? '');
      }
      const node = { name: name.replace(/^.*:/, ''), attrs, children: [], text: '' };
      open.at(-1)!.children.push(node);
      if (closed) continue;
      if (open.length > mostDepth) throw new Error('It is nested too deep.');
      open.push(node);
    }
  }
  return root;
}

/** The one that these names lead to. */
export function at(node: XmlNode | undefined, ...names: string[]): XmlNode | undefined {
  let now = node;
  for (const name of names) now = now?.children.find((child) => child.name === name);
  return now;
}

/** All with this name, however deep. */
export function every(node: XmlNode | undefined, name: string): XmlNode[] {
  if (!node) return [];
  return node.children.flatMap((child) => [
    ...(child.name === name ? [child] : []),
    ...every(child, name),
  ]);
}
