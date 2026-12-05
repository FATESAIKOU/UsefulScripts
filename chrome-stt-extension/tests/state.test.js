import test from 'node:test';
import assert from 'node:assert/strict';
import { STATES, createInitialState, transition } from '../js/state.js';

const run = (s, ...types) => types.reduce((acc, type) => transition(acc, { type }), s);

test('lifecycle with pause: idle -> requesting -> running -> paused -> running -> stopping -> idle', () => {
  let s = createInitialState();
  s = run(s, 'REQUEST_START', 'STREAM_READY');
  assert.equal(s.status, STATES.RUNNING);
  s = run(s, 'PAUSE');
  assert.equal(s.status, STATES.PAUSED);
  assert.equal(s.userWantsRecording, true);
  s = run(s, 'RESUME');
  assert.equal(s.status, STATES.RUNNING);
  s = run(s, 'REQUEST_STOP', 'STOPPED');
  assert.equal(s.status, STATES.IDLE);
});

test('pause is only allowed while running or restarting', () => {
  const idle = createInitialState();
  assert.equal(transition(idle, { type: 'PAUSE' }), idle);
  const requesting = run(idle, 'REQUEST_START');
  assert.equal(transition(requesting, { type: 'PAUSE' }), requesting);
  const restarting = run(idle, 'REQUEST_START', 'STREAM_READY', 'RECOGNITION_END_RETRY');
  assert.equal(transition(restarting, { type: 'PAUSE' }).status, STATES.PAUSED);
});

test('resume is only allowed from paused', () => {
  const running = run(createInitialState(), 'REQUEST_START', 'STREAM_READY');
  assert.equal(transition(running, { type: 'RESUME' }), running);
});

test('stop from paused works; recognition end events do not restart while paused', () => {
  let s = run(createInitialState(), 'REQUEST_START', 'STREAM_READY', 'PAUSE');
  assert.equal(transition(s, { type: 'RECOGNITION_END_RETRY' }), s);
  s = run(s, 'REQUEST_STOP');
  assert.equal(s.status, STATES.STOPPING);
  assert.equal(s.userWantsRecording, false);
});

test('start is rejected while paused; error and reset still work', () => {
  const paused = run(createInitialState(), 'REQUEST_START', 'STREAM_READY', 'PAUSE');
  assert.equal(transition(paused, { type: 'REQUEST_START' }), paused);
  const failed = transition(paused, { type: 'FAIL', errorCode: 'x' });
  assert.equal(failed.status, STATES.ERROR);
  assert.equal(run(failed, 'RESET').status, STATES.IDLE);
});
