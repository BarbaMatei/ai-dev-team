export const clean = (text) => text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');

export function parseOutput(text, format) {
  const lines = clean(text).split('\n');
  if (format === 'dotnet') {
    let total = 0;
    let passed = 0;
    let failed = 0;
    let seen = false;
    let block = false;
    for (const l of lines) {
      if (/No test matches the given testcase filter|No test is available/.test(l)) seen = true;
      block = /^Test run summary: /.test(l) || (block && l.startsWith('  '));
      const mtp = block && /^ {2}(total|failed|succeeded): (\d+)(?: |$)/.exec(l);
      if (mtp) {
        seen = true;
        const n = Number(mtp[2]);
        if (mtp[1] === 'total') total += n;
        else if (mtp[1] === 'failed') failed += n;
        else passed += n;
        continue;
      }
      if (!/\bTotal:\s*\d+/.test(l)) continue;
      seen = true;
      const num = (k) => Number(new RegExp(`${k}:\\s*(\\d+)`).exec(l)?.[1] ?? 0);
      total += num('Total');
      passed += num('Passed');
      failed += num('Failed');
    }
    if (!seen) return null;
    const name = (l) => /^\s*Failed (\S+)/.exec(l)?.[1] ?? /^failed(?: \([^)]*\))* (.+?)(?: \([\dhms ]+\))?$/.exec(l)?.[1];
    const failures = lines.map(name).filter(Boolean);
    return { total, passed, failed, failures: [...new Set(failures)] };
  }
  if (format === 'vitest') {
    const line = lines.find((l) => /^\s*Tests\s+.*\(\d+\)/.test(l));
    if (!line) return null;
    const num = (re) => Number(re.exec(line)?.[1] ?? 0);
    const failures = lines.map((l) => /^\s*FAIL\s+(.+?)\s*$/.exec(l)?.[1]).filter(Boolean);
    return { total: num(/\((\d+)\)/), passed: num(/(\d+) passed/), failed: num(/(\d+) failed/), failures: [...new Set(failures)] };
  }
  return null;
}
