'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { roomOf, floorOf } = require('../src/services/defects');

test('defect: nomor kamar dibaca dari lokasi', () => {
  assert.equal(roomOf('Kamar 512'), '512');
  assert.equal(roomOf('Kmr. 305 kamar mandi'), '305');
  assert.equal(roomOf('room 1203a'), '1203A');
  assert.equal(roomOf('512 - wastafel'), '512');
  assert.equal(roomOf('Lobby'), null);
  assert.equal(roomOf('Kitchen lantai 2'), null);
  assert.equal(roomOf('Genset 2000 kVA'), null);
  assert.equal(floorOf('512'), '5');
  assert.equal(floorOf('1203A'), '12');
});
