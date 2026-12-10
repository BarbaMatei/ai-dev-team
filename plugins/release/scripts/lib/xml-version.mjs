const PLAIN = /<Version>(\d+\.\d+\.\d+)<\/Version>/;

const mask = (text) => text.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));

export function readXmlVersion(text) {
  return PLAIN.exec(mask(text))?.[1] ?? null;
}

export function writeXmlVersion(text, version) {
  const m = PLAIN.exec(mask(text));
  const at = m.index + '<Version>'.length;
  return text.slice(0, at) + version + text.slice(at + m[1].length);
}
