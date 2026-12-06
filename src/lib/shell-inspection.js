// Interpret only straightforward inspection commands for display. The original tool record is kept intact.
const tokenPattern = /(?:\r\n|[\r\n;]|\|(?!\|))|[^\S\r\n]+|'(?:''|[^'\r\n])*'(?=$|[\s;|])|"[^"$`\r\n]*"(?=$|[\s;|])|[^\s'"`$;|&<>(){}@]+(?=$|[\s;|])/gy;
const preamble = /^\s*\$ErrorActionPreference\s*=\s*(?:'Stop'|"Stop")\s*[;\r\n]/i;
const psCommon = '-erroraction -warningaction';
const powerShell = {
  'get-content': { name: 'read_file', flags: '-raw -force -asbytestream', values: '-literalpath -path -encoding -totalcount -head -tail -readcount' },
  'get-childitem': { name: 'list_directory', flags: '-force -recurse -name -file -directory -hidden', values: '-literalpath -path -filter -include -exclude -depth' },
  'select-string': { name: 'search_text', flags: '-simplematch -casesensitive -list -quiet -allmatches -notmatch', values: '-literalpath -path -pattern -encoding -context' },
  'get-item': { name: 'inspect_path', flags: '-force', values: '-literalpath -path' },
  'test-path': { name: 'inspect_path', flags: '-isvalid', values: '-literalpath -path -pathtype' },
  'get-location': { name: 'list_directory', flags: '', values: '' },
};
const aliases = new Map([
  ['cat', 'get-content'], ['gc', 'get-content'], ['dir', 'get-childitem'], ['ls', 'get-childitem'], ['gci', 'get-childitem'],
  ['sls', 'select-string'], ['gi', 'get-item'], ['gl', 'get-location'],
]);
const select = { flags: '-unique', values: '-property -expandproperty -first -last -skip -skiplast -index' };
const ripgrep = {
  flags: '--files -n --line-number -N --no-line-number -F --fixed-strings -i --ignore-case -S --smart-case -s --case-sensitive -l --files-with-matches -c --count -v --invert-match -w --word-regexp -x --line-regexp --hidden --no-ignore --no-ignore-vcs --no-heading --heading --with-filename -H --no-filename -I --no-config',
  values: '-g --glob --iglob -t --type -T --type-not -m --max-count -C --context -A --after-context -B --before-context --max-depth --max-columns --color -e --regexp',
};

function parseArguments(args, { flags, values }, pwsh) {
  const allowedFlags = new Set(flags.split(' '));
  const allowedValues = new Set((values + (pwsh ? ' ' + psCommon : '')).split(' '));
  const operands = [], options = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!pwsh && arg === '--') { operands.push(...args.slice(index + 1)); break; }
    if (!arg.startsWith('-')) { operands.push(arg); continue; }
    const name = pwsh ? arg.toLowerCase() : arg;
    if (allowedFlags.has(name)) options.set(name, true);
    else if (allowedValues.has(name) && args[index + 1] !== undefined && !args[index + 1].startsWith('-')) {
      options.set(name, args[++index]);
    } else return null;
  }
  return { operands, options };
}

function inspection(stages) {
  const [[verb, ...args], ...pipeline] = stages;
  if (!verb || pipeline.some(([stage, ...filters]) => stage?.toLowerCase() !== 'select-object' || !parseArguments(filters, select, true))) return null;
  const command = verb.toLowerCase();
  const program = aliases.get(command) || command;
  const rg = program === 'rg' || program === 'rg.exe';
  const spec = rg ? ripgrep : Object.hasOwn(powerShell, program) && powerShell[program];
  if (!spec) return null;
  const parsed = parseArguments(args, spec, !rg);
  if (!parsed) return null;
  const { operands, options } = parsed;
  if (rg && options.has('--files')) return { name: 'list_directory', target: operands[0] || '.' };
  const suppliedPath = options.get('-literalpath') || options.get('-path');
  if (spec.name === 'search_text' || rg) {
    const suppliedQuery = options.get('-pattern') ?? options.get('-e') ?? options.get('--regexp');
    const query = suppliedQuery ?? operands[0];
    return query ? { name: 'search_text', query, target: suppliedPath || operands[suppliedQuery === undefined ? 1 : 0] || '.' } : null;
  }
  if (operands.length > 1 || suppliedPath && operands.length) return null;
  const target = suppliedPath || operands[0];
  if (spec.name === 'read_file' && !target) return null;
  return { name: spec.name, target: target || '.' };
}

export function shellInspections(command) {
  if (typeof command !== 'string' || !command || command.length > 16_000) return [];
  const source = command.replace(preamble, '').trim();
  const pattern = new RegExp(tokenPattern.source, tokenPattern.flags);
  const result = [];
  let stages = [[]], token;
  const append = () => {
    if (stages.length === 1 && !stages[0].length) return true;
    const row = inspection(stages);
    if (!row) return false;
    result.push(row);
    stages = [[]];
    return true;
  };
  while (pattern.lastIndex < source.length) {
    token = pattern.exec(source)?.[0];
    if (!token) return [];
    if (token === '|') {
      if (!stages.at(-1).length) return [];
      stages.push([]);
    } else if (token === ';' || token.includes('\n') || token === '\r') {
      if (!append()) return [];
    } else if (token.trim()) {
      const value = token[0] === "'" ? token.slice(1, -1).replaceAll("''", "'")
        : token[0] === '"' ? token.slice(1, -1) : token;
      stages.at(-1).push(value);
    }
  }
  return append() ? result : [];
}
