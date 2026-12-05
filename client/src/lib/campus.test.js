import { describe, expect, test } from 'vitest';
import { campusOf } from './campus';

describe('campusOf', () => {
  test('returns Mason Korea when source is gmu-masonkorea', () => {
    expect(campusOf({ source: 'gmu-masonkorea', section: '001' })).toBe('Mason Korea');
    expect(campusOf({ source: 'gmu-masonkorea', section: 'DL1' })).toBe('Mason Korea');
    expect(campusOf({ source: 'gmu-masonkorea' })).toBe('Mason Korea');
  });

  test('returns Mason Korea when section matches K<digits> or <digits>K<digits>', () => {
    expect(campusOf({ section: 'K01', source: 'upload' })).toBe('Mason Korea');
    expect(campusOf({ section: 'k2' })).toBe('Mason Korea');
    expect(campusOf({ section: '001K1' })).toBe('Mason Korea');
    expect(campusOf({ section: '12k34' })).toBe('Mason Korea');
  });

  test('returns Online when section contains DL, NET, or ONL (case-insensitive)', () => {
    expect(campusOf({ section: 'DL1', source: 'gmu-cs' })).toBe('Online');
    expect(campusOf({ section: 'DL2' })).toBe('Online');
    expect(campusOf({ section: 'dl3' })).toBe('Online');
    expect(campusOf({ section: 'NET' })).toBe('Online');
    expect(campusOf({ section: 'net1' })).toBe('Online');
    expect(campusOf({ section: 'ONL' })).toBe('Online');
    expect(campusOf({ section: '001-onl' })).toBe('Online');
  });

  test('returns null for regular Fairfax sections and missing inputs', () => {
    expect(campusOf({ section: '001', source: 'gmu-cs' })).toBeNull();
    expect(campusOf({ section: '002', source: 'upload' })).toBeNull();
    expect(campusOf({ section: 'H01' })).toBeNull();
    expect(campusOf({ section: '' })).toBeNull();
    expect(campusOf({})).toBeNull();
    expect(campusOf(null)).toBeNull();
    expect(campusOf(undefined)).toBeNull();
  });

  test('labels only GMU courses', () => {
    expect(campusOf({ section: 'K1' }, 'gatech:CS1331')).toBeNull();
    expect(campusOf({ section: 'DL1' }, 'unc:COMP110')).toBeNull();
    expect(campusOf({ section: 'K01' }, 'ECON103')).toBe('Mason Korea');
  });
});
