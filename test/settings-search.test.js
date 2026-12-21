import test from 'node:test';
import assert from 'node:assert/strict';
import { searchSettings } from '../src/settings-search.js';

const sections = [{ id: 'reading', label: 'Reading' }, { id: 'listening', label: 'Listening' }];
test('search combines terms across heading, section and keywords', () => {
  assert.equal(searchSettings('   PDF  language ', sections)[0].selector, '#ocr-language');
  assert.equal(searchSettings(' Reading   SPEED ', sections)[0].title, 'Reading speed');
  assert.equal(searchSettings('reading research', sections)[0].selector, '#reading-profiles');
  assert.equal(searchSettings('audio buffer', sections)[0].selector, '[data-key="readAheadMinutes"]');
  assert.equal(searchSettings('table pause', sections)[0].selector, '[data-key="rowPauseMs"]');
  assert.equal(searchSettings('paragraph break', sections)[0].selector, '[data-key="paragraphPauseMs"]');
  assert.equal(searchSettings('LISTENING replacement', sections)[0].selector, '#section-listening-rule-find');
  assert.equal(searchSettings('sleep timer', sections)[0].selector, '#section-listening-sleep-fade');
});
test('search excludes missing sections and treats user input as plain text', () => {
  assert.deepEqual(searchSettings('spending', sections), []);
  assert.deepEqual(searchSettings('.*', sections), []);
  assert.deepEqual(searchSettings('reading', []), []);
});
