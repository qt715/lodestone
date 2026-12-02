import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { DEMO_DEFINITION } from '../device/layout';
import { createMockKeyboard } from '../mock';
import { AdvancedMode, AnalogApi, BasicMode, SocdType, decodeProfile, emptyDks, encodeProfile, resolveKeyConfig } from './analog';

const golden = Uint8Array.from(Buffer.from(readFileSync(new URL('./fixtures/profile-golden.hex', import.meta.url), 'utf8').trim(), 'hex'));

describe('profile codec matches the firmware struct layout (ARM GCC golden)', () => {
  const p = decodeProfile(golden, 6, 16);

  test('global and per-key bitfields', () => {
    expect(p.global).toEqual({ mode: BasicMode.Rapid, actuation: 20, rtPress: 4, rtRelease: 5, advanced: 0, advancedData: 0 });
    expect(p.keys[2][2]).toMatchObject({ mode: BasicMode.RapidContinuous, actuation: 15, rtPress: 1, rtRelease: 2 });
    expect(p.keys[3][1]).toEqual({
      mode: BasicMode.Regular,
      actuation: 39,
      rtPress: 63,
      rtRelease: 33,
      advanced: AdvancedMode.Dks,
      advancedData: 7,
    });
    expect(p.keys[5][6]).toMatchObject({ advanced: AdvancedMode.Gamepad, advancedData: 13 });
  });

  test('DKS, SOCD, name and crc', () => {
    expect(p.dks[7]).toMatchObject({ shallowAct: 10, shallowDeact: 9, deepAct: 35, deepDeact: 33, keycodes: [0x0004, 0, 0, 0x7e0b] });
    expect(p.dks[7].actions[0]).toEqual({ shallowAct: 2, shallowDeact: 1, deepAct: 6, deepDeact: 7 });
    expect(p.socd[19]).toEqual({ key1: { row: 3, col: 1 }, key2: { row: 3, col: 3 }, type: SocdType.LastKeystroke });
    expect(p.name).toBe('Gaming');
    expect(p.crc16).toBe(0xbeef);
  });

  test('encode reproduces the firmware bytes', () => {
    expect(Buffer.from(encodeProfile(p, 6, 16)).toString('hex')).toBe(Buffer.from(golden).toString('hex'));
  });
});

test('key settings fall back to the global ones like update_key_config', () => {
  const p = decodeProfile(golden, 6, 16);
  expect(resolveKeyConfig(p, p.keys[0][0])).toEqual({ mode: BasicMode.Rapid, actuation: 20, rtPress: 4, rtRelease: 5 });
  // Own press sensitivity, no own release: release comes from the global release, not from the key's press.
  expect(resolveKeyConfig(p, { ...p.keys[0][0], rtPress: 9 })).toMatchObject({ rtPress: 9, rtRelease: 5 });
});

describe('AnalogApi against the mock firmware', () => {
  const def = DEMO_DEFINITION;
  const setup = () => {
    const kb = createMockKeyboard(def);
    return { kb, api: new AnalogApi(kb, def.rows, def.cols) };
  };

  test('per-key travel only touches the selected keys and reads back through raw chunks', async () => {
    const { api } = setup();
    const info = await api.getProfilesInfo();
    expect(info).toEqual({ current: 0, count: 3, size: 860, dksCount: 20, socdCount: 20 });
    await api.setTravel(1, BasicMode.RapidContinuous, 12, 2, 3, [
      { row: 2, col: 2 },
      { row: 3, col: 15 },
    ]);
    const p = await api.getProfile(1, info);
    expect(p.keys[2][2]).toMatchObject({ mode: BasicMode.RapidContinuous, actuation: 12, rtPress: 2, rtRelease: 3 });
    expect(p.keys[3][15]).toMatchObject({ mode: BasicMode.RapidContinuous });
    expect(p.keys[2][3].mode).toBe(BasicMode.Global);
    expect((await api.getProfile(0, info)).keys[2][2].mode).toBe(BasicMode.Global);
  });

  test('global travel and invalid requests', async () => {
    const { api } = setup();
    await api.setTravel(0, BasicMode.Rapid, 15, 1, 1, 'global');
    expect((await api.getProfile(0, await api.getProfilesInfo())).global).toMatchObject({ mode: BasicMode.Rapid, actuation: 15 });
    await expect(api.setTravel(0, BasicMode.Global, 15, 1, 1, 'global')).rejects.toThrow('rejected');
    await expect(api.setTravel(0, BasicMode.Rapid, 40, 1, 1, 'global')).rejects.toThrow('rejected');
  });

  test('DKS round trip through SET_ADVANCE_MODE', async () => {
    const { api } = setup();
    const dks = {
      ...emptyDks(),
      shallowAct: 8,
      shallowDeact: 7,
      deepAct: 36,
      deepDeact: 34,
      keycodes: [0x04, 0xe1, 0, 0] as [number, number, number, number],
    };
    dks.actions[1] = { shallowAct: 6, shallowDeact: 0, deepAct: 2, deepDeact: 1 };
    await api.setDks(2, { row: 3, col: 1 }, 5, dks);
    const p = await api.getProfile(2, await api.getProfilesInfo());
    expect(p.dks[5]).toEqual(dks);
    expect(p.keys[3][1]).toMatchObject({ advanced: AdvancedMode.Dks, advancedData: 5 });
    await api.clearAdvanced(2, { row: 3, col: 1 });
    expect((await api.getProfile(2, await api.getProfilesInfo())).keys[3][1].advanced).toBe(AdvancedMode.None);
  });

  test('SOCD rejects pairing a key with itself', async () => {
    const { api } = setup();
    await expect(api.setSocd(0, 0, { row: 3, col: 1 }, { row: 3, col: 1 }, SocdType.LastKeystroke)).rejects.toThrow();
    await api.setSocd(0, 0, { row: 3, col: 1 }, { row: 3, col: 3 }, SocdType.LastKeystroke);
    expect((await api.getProfile(0, await api.getProfilesInfo())).socd[0].type).toBe(SocdType.LastKeystroke);
  });

  test('profile name is truncated to what the firmware accepts', async () => {
    const { api } = setup();
    await api.setProfileName(0, 'x'.repeat(40));
    expect((await api.getProfile(0, await api.getProfilesInfo())).name).toBe('x'.repeat(28));
  });
});
