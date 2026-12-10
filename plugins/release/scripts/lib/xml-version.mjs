const PLAIN = /<Version>(\d+\.\d+\.\d+)<\/Version>/;

const mask = (text) => text.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));

const inPropertyGroup = (masked, at) => masked.lastIndexOf('<PropertyGroup', at) > masked.lastIndexOf('</PropertyGroup', at);

function find(text) {
  const masked = mask(text);
  if (/<Version(Prefix|Suffix)[\s/>]/.test(masked)) throw new Error('sets <VersionPrefix> or <VersionSuffix>; use one <Version> instead');
  const pv = /<PackageVersion[\s/>]/g;
  for (let p; (p = pv.exec(masked));) if (inPropertyGroup(masked, p.index)) throw new Error('sets <PackageVersion>, so the packed version could differ from the tag');
  const tags = masked.match(/<Version[\s/>]/g)?.length ?? 0;
  if (tags > 1) throw new Error('has more than one <Version>');
  if (tags === 0) throw new Error('has no <Version>');
  const m = PLAIN.exec(masked);
  if (!m) throw new Error('has a <Version> that is not a plain x.y.z');
  if (!inPropertyGroup(masked, m.index)) throw new Error('has no <Version>');
  return m;
}

export const readXmlVersion = (text) => find(text)[1];

export function writeXmlVersion(text, version) {
  const m = find(text);
  const at = m.index + '<Version>'.length;
  return text.slice(0, at) + version + text.slice(at + m[1].length);
}
