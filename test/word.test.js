import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MASK15, MASK16, signExtend, overflowCorrect, add16, add15,
  neg15, neg16, isPlusZero, isMinusZero15, toNumber15, fromNumber15, overflowOf,
} from '../src/core/word.js';

test('masks', () => {
  assert.equal(MASK15, 0o77777);
  assert.equal(MASK16, 0o177777);
});

test('add16: 1 + -1 = -0', () => {
  assert.equal(add16(0o000001, 0o177776), 0o177777);
});

test('add16: positive overflow', () => {
  const s = add16(0o037777, 0o000001);
  assert.equal(s, 0o040000);
  assert.equal(overflowOf(s), 1);
});

test('add16: negative overflow', () => {
  const s = add16(0o140000, 0o177776);
  assert.equal(s, 0o137777);
  assert.equal(overflowOf(s), -1);
});

test('add16: end-around carry and no overflow', () => {
  assert.equal(add16(0, 0), 0);
  assert.equal(overflowOf(0o177777), 0);
  assert.equal(overflowOf(0), 0);
});

test('signExtend', () => {
  assert.equal(signExtend(0o40000), 0o140000);
  assert.equal(signExtend(0o37777), 0o037777);
  assert.equal(signExtend(0o77777), 0o177777);
});

test('overflowCorrect keeps bit 16 as sign, drops bit 15', () => {
  assert.equal(overflowCorrect(0o040000), 0o00000);
  assert.equal(overflowCorrect(0o137777), 0o77777);
  assert.equal(overflowCorrect(0o140000), 0o40000);
  assert.equal(overflowCorrect(0o037777), 0o37777);
});

test('add15', () => {
  assert.equal(add15(0o77776, 0o00001), 0o77777);
  assert.equal(add15(0o00001, 0o00001), 0o00002);
});

test('toNumber15 / fromNumber15', () => {
  assert.equal(toNumber15(0o77776), -1);
  assert.ok(Object.is(toNumber15(0o77777), -0));
  assert.equal(toNumber15(0o00000), 0);
  assert.ok(Object.is(toNumber15(0), 0));
  assert.equal(toNumber15(0o37777), 16383);
  assert.equal(toNumber15(0o40000), -16383);
  assert.equal(fromNumber15(-0), 0o77777);
  assert.equal(fromNumber15(0), 0);
  assert.equal(fromNumber15(-1), 0o77776);
  assert.equal(fromNumber15(5), 5);
});

test('neg and zero predicates', () => {
  assert.equal(neg15(0), 0o77777);
  assert.equal(neg15(0o77777), 0);
  assert.equal(neg16(0), 0o177777);
  assert.ok(isPlusZero(0));
  assert.ok(!isPlusZero(0o77777));
  assert.ok(isMinusZero15(0o77777));
  assert.ok(!isMinusZero15(0));
});
