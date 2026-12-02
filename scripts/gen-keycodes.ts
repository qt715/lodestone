import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Usage: bun scripts/gen-keycodes.ts <path to a Keychron/qmk_firmware checkout>
const root = process.argv[2];
if (!root) throw new Error('Pass the root of the Keychron QMK checkout');
const header = await readFile(join(root, 'quantum/keycodes.h'), 'utf8');
const version = /^#define QMK_KEYCODES_VERSION "([\d.]+)"/m.exec(header)?.[1];
if (!version) throw new Error('Missing QMK_KEYCODES_VERSION');
const directory = join(root, 'data/constants/keycodes');
const groups = new Map<string, [string, string][]>();
const compareVersions = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
for (const file of (await readdir(directory)).sort()) {
  const match = /^keycodes_([\d.]+)(?:_(.+))?\.hjson$/.exec(file);
  if (!match || compareVersions(match[1], version) > 0) continue;
  const group = match[2] ?? '';
  const files = groups.get(group) ?? [];
  files.push([match[1], file]);
  groups.set(group, files);
}

type Entry = { key: string; group: string; label?: string; aliases?: string[] };
const entries = new Map<number, Entry>();
const legacyRgb = new Map<number, string[]>();
for (const files of groups.values()) {
  const fragment = new Map<number, Entry>();
  for (const [, file] of files.sort(([a], [b]) => compareVersions(a, b))) {
    const source = await readFile(join(directory, file), 'utf8');
    if (!source.trim()) continue;
    // These QMK fragments use quoted strings. The extra HJSON syntax (over JSON5)
    // is optional commas after a value at the end of a line.
    const data = Bun.JSON5.parse(source.replace(/([}\]"])([\t ]*\r?\n[\t ]*")/g, '$1,$2')) as {
      keycodes?: Record<string, Entry | '!delete!'>;
    };
    for (const [code, entry] of Object.entries(data.keycodes ?? {})) {
      const kc = Number(code);
      if (entry === '!delete!') fragment.delete(kc);
      else {
        const prev = fragment.get(kc);
        if (entry.group === 'rgb' && kc >= 0x7820 && kc <= 0x782a) {
          legacyRgb.set(
            kc,
            [entry.key, ...(entry.aliases ?? [])].filter((name) => name.startsWith('RGB_')),
          );
        }
        const aliases = entry.aliases?.[0] === '!reset!' ? entry.aliases.slice(1) : [...(prev?.aliases ?? []), ...(entry.aliases ?? [])];
        fragment.set(kc, { ...prev, ...entry, aliases });
      }
    }
  }
  for (const [code, entry] of fragment) entries.set(code, entry);
}

const defines = [...header.matchAll(/^\s+(\w+)\s*=\s*(\w+),$/gm)];
const enumBody = header.split('enum qk_keycode_defines {')[1]?.split('};')[0];
if (!enumBody) throw new Error('Missing qk_keycode_defines');
const canon = [...enumBody.matchAll(/^\s+(\w+)\s*=\s*(0x[\dA-F]+),$/gm)];
const headerAliases = new Map<string, string[]>();
for (const [, alias, name] of defines) {
  if (Number.isNaN(Number(name))) {
    const aliases = headerAliases.get(name) ?? [];
    aliases.push(alias);
    headerAliases.set(name, aliases);
  }
}
// Keychron adds a few entries directly in the header. Take the numeric values
// and preferred names from the header, with UI metadata from the HJSON overlays.
const lines = canon.map(([, key, raw]) => {
  const code = Number(raw);
  const entry = entries.get(code);
  const group = entry?.group ?? (code < 0x100 ? 'basic' : 'quantum');
  const aliases = [...(headerAliases.get(key) ?? []), ...(legacyRgb.get(code) ?? [])];
  return `  [0x${code.toString(16).toUpperCase().padStart(4, '0')}, ${[key, group, entry?.label ?? '', ...new Set(aliases)].map((s) => JSON.stringify(s)).join(', ')}],`;
});
const output = [
  `// Generated from Keychron QMK keycode fragments (version ${version}) by scripts/gen-keycodes.ts.`,
  'export const qmkKeycodes: readonly (readonly [code: number, name: string, group: string, label: string, ...aliases: string[]])[] = [',
  ...lines,
  '];',
  '',
].join('\n');
await writeFile(new URL('../src/lib/keycodes/generated.ts', import.meta.url), output);
