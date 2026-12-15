import { MAX_RULE_TEXT, MAX_SPEECH_RULES, normalizeReplacement } from './speech-rules.js';

const FORMAT = 'tellry-pronunciation';
export const MAX_DICTIONARY_BYTES = 1024 * 1024;

export function exportDictionary(replacements) {
  return JSON.stringify({ format: FORMAT, version: 1, replacements }, null, 2);
}

function hasFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

// JSON.parse keeps only the last occurrence of a key. For this fixed schema,
// count all member separators outside strings after validating JSON syntax.
function memberCount(text) {
  let quoted = false;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') count++;
  }
  return count;
}

// Storage normalization is deliberately forgiving. Files must instead be
// lossless, including explicit empty replacements (skip) and all switches.
export function previewDictionary(text, existing) {
  if (typeof text !== 'string' || text.length > MAX_DICTIONARY_BYTES
      || new TextEncoder().encode(text).length > MAX_DICTIONARY_BYTES) {
    throw new Error('Choose a JSON file up to 1 MiB.');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!hasFields(data, ['format', 'version', 'replacements']) || data.format !== FORMAT
      || data.version !== 1 || !Array.isArray(data.replacements)) {
    throw new Error('Choose a Tellry pronunciation dictionary (version 1).');
  }
  const count = data.replacements.length;
  if (!count) throw new Error('The dictionary is empty.');
  if (existing.length + count > MAX_SPEECH_RULES) {
    throw new Error(`Cannot add ${count} entries. Only ${MAX_SPEECH_RULES - existing.length} of ${MAX_SPEECH_RULES} slots are free.`);
  }
  const ids = new Set(existing.map(rule => rule.id));
  const flags = ['matchCase', 'wholeWord', 'enabled'];
  const fields = ['id', 'find', 'replace', ...flags];
  const entries = data.replacements.map((raw, index) => {
    const rule = normalizeReplacement(raw, index);
    if (!rule || !hasFields(raw, fields)
        || rule.id !== raw.id || flags.some(key => typeof raw[key] !== 'boolean')) {
      throw new Error(`Invalid entry ${index + 1}. Check the ID, switches and text (up to ${MAX_RULE_TEXT} characters per field, no control characters).`);
    }
    if (ids.has(rule.id)) {
      throw new Error(`Entry ${index + 1} repeats an ID in this file or your dictionary. Nothing was imported.`);
    }
    ids.add(rule.id);
    return rule;
  });
  if (memberCount(text) !== 3 + count * fields.length) throw new Error('The JSON contains duplicate fields.');
  return entries;
}
