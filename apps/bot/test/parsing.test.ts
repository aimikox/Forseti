import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { levelFromXp, totalXpForLevel, xpToNextLevel } from '@forseti/shared';
import { formatDuration, parseDuration } from '../src/core/duration.js';
import { parseUserId, renderTemplate, splitArgs } from '../src/core/format.js';
import { escapeHtml, parseMatrixTo } from '../src/matrix/markup.js';
import { parseRoomRef } from '../src/modules/policy/common.js';

describe('parseDuration', () => {
  it('understands English and German units', () => {
    assert.equal(parseDuration('10m'), 600_000);
    assert.equal(parseDuration('1h30m'), 5_400_000);
    assert.equal(parseDuration('2d'), 2 * 86_400_000);
    assert.equal(parseDuration('1 std 5 min'), 3_900_000);
    assert.equal(parseDuration('3t'), 3 * 86_400_000);
  });

  it('formats durations with the two largest units', () => {
    assert.equal(formatDuration(0), '0 seconds');
    assert.equal(formatDuration(61_000), '1 minute 1 second');
    assert.equal(formatDuration(8 * 86_400_000 + 3_600_000 + 5_000), '1 week 1 day');
  });

  it('rejects anything it does not fully understand', () => {
    assert.equal(parseDuration('10x'), null);
    assert.equal(parseDuration('10m and more'), null);
    assert.equal(parseDuration('0m'), null);
    assert.equal(parseDuration(''), null);
    assert.equal(parseDuration(undefined), null);
  });
});

describe('Matrix references', () => {
  it('reads user IDs from text, pills and matrix.to links', () => {
    assert.equal(parseUserId('@anna:example.org'), '@anna:example.org');
    assert.equal(parseUserId('<@@anna:example.org>'), '@anna:example.org');
    assert.equal(parseUserId('https://matrix.to/#/@anna:example.org'), '@anna:example.org');
    assert.equal(parseUserId('anna'), null);
  });

  it('reads room IDs, aliases and matrix.to links with via', () => {
    assert.deepEqual(parseRoomRef('!abc:example.org'), { idOrAlias: '!abc:example.org', via: [] });
    assert.deepEqual(parseRoomRef('<##chat:example.org>'), { idOrAlias: '#chat:example.org', via: [] });
    assert.deepEqual(parseRoomRef('https://matrix.to/#/!abc:example.org?via=example.org&via=other.org'), {
      idOrAlias: '!abc:example.org',
      via: ['example.org', 'other.org'],
    });
    assert.equal(parseRoomRef('https://matrix.to/#/@anna:example.org'), null);
    assert.equal(parseRoomRef('#no-server'), null);
  });

  it('decodes matrix.to links including event IDs', () => {
    assert.deepEqual(parseMatrixTo('https://matrix.to/#/%21abc%3Aexample.org/%24event'), { id: '!abc:example.org', eventId: '$event' });
    assert.equal(parseMatrixTo('https://example.org/#/!abc:example.org'), null);
  });
});

describe('text helpers', () => {
  it('fills placeholders and leaves unknown ones alone', () => {
    assert.equal(
      renderTemplate('Hi {user.name}, welcome to {server}! {unknown}', { 'user.name': 'Anna', server: 'Mochi' }),
      'Hi Anna, welcome to Mochi! {unknown}',
    );
  });

  it('keeps {range} within its bounds', () => {
    for (let i = 0; i < 50; i++) {
      const n = Number(renderTemplate('{range:3-5}', {}));
      assert.ok(n >= 3 && n <= 5, String(n));
    }
  });

  it('splits arguments with quotes, also German ones', () => {
    assert.deepEqual(splitArgs('poll "Was spielen wir?" „Mario Kart“ Tetris'), ['poll', 'Was spielen wir?', 'Mario Kart', 'Tetris']);
  });

  it('escapes HTML', () => {
    assert.equal(escapeHtml('<b>"x" & y</b>'), '&lt;b&gt;&quot;x&quot; &amp; y&lt;/b&gt;');
  });
});

describe('levels', () => {
  it('fits XP and levels together', () => {
    assert.equal(xpToNextLevel(0), 100);
    assert.deepEqual(levelFromXp(0), { level: 0, levelXp: 0, levelXpNeeded: 100 });
    assert.equal(levelFromXp(totalXpForLevel(7)).level, 7);
    assert.equal(levelFromXp(totalXpForLevel(7) - 1).level, 6);
  });
});
