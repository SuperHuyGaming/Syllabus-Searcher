import { describe, expect, test } from 'vitest';
import { findProfessor, professorSlug, matchProfessors, likelySpellings } from './professors';

describe('professors', () => {
  test('slugs match the API', () => {
    expect(professorSlug('Zaman, A')).toBe('zaman-a');
    expect(professorSlug('González, A')).toBe('gonzalez-a');
  });

  test('finds a merged surname', () => {
    const list = [{ slug: 'kamberi-s' }, { slug: 'chen-j' }, { slug: 'chen-s' }];
    expect(findProfessor(list, 'kamberi')).toEqual({ slug: 'kamberi-s' });
    expect(findProfessor(list, 'chen-j')).toEqual({ slug: 'chen-j' });
    expect(findProfessor(list, 'chen')).toBeNull();
  });
});

describe('matchProfessors', () => {
  const professors = [
    { name: 'Gonzalez Samudio, David', slug: 'gonzalez-samudio-david' },
    { name: 'González, Ana', slug: 'gonzalez-ana' },
    { name: 'Davis, Mark', slug: 'davis-mark' },
    { name: 'Zhu, Ziwei', slug: 'zhu-ziwei' },
  ];
  const names = (q) => matchProfessors(professors, q).map((p) => p.name);

  test('finds a professor by first name, last name or second surname', () => {
    expect(names('ziwei')).toEqual(['Zhu, Ziwei']);
    expect(names('zhu')).toEqual(['Zhu, Ziwei']);
    expect(names('samudio')).toEqual(['Gonzalez Samudio, David']);
  });

  test('matches word starts, ignoring accents and order', () => {
    expect(names('gonz')).toEqual(['Gonzalez Samudio, David', 'González, Ana']);
    expect(names('david gonz')).toEqual(['Gonzalez Samudio, David']);
    expect(names('ana gonzalez')).toEqual(['González, Ana']);
  });

  test('lists surname matches before first-name matches', () => {
    expect(names('dav')).toEqual(['Davis, Mark', 'Gonzalez Samudio, David']);
  });

  test('an empty search lists everyone, up to the limit', () => {
    expect(matchProfessors(professors, '  ', 2)).toHaveLength(2);
  });

  test("ignores straight and curly apostrophes without falsely matching split words", () => {
    const withApostrophes = [
      { name: "O'Brien, Kristen", slug: 'o-brien-kristen' },
      { name: 'O’Brien, Kevin', slug: 'o-brien-kevin' },
      { name: 'Brien, Oliver', slug: 'brien-oliver' },
    ];
    for (const q of ['obrien', "o'brien", 'O’Brien']) {
      expect(matchProfessors(withApostrophes, q).map((p) => p.name)).toEqual([
        'O’Brien, Kevin',
        "O'Brien, Kristen",
      ]);
    }
  });
});

describe('likelySpellings', () => {
  test('groups spellings of one person, fullest name first', () => {
    const names = ['Gonzalez Hernandez, A', 'González, Ana', 'Zhu, Z', 'Chen, S', 'Chen, Songqing', 'Chen, J', 'Staff', 'All Instructors', 'Kamberi'];
    expect(likelySpellings(names)).toEqual([
      ['Chen, Songqing', 'Chen, S'],
      ['González, Ana', 'Gonzalez Hernandez, A'],
    ]);
  });

  test('different first names are different people (pairs seen on production)', () => {
    const names = ['Smith, Cynthia', 'Smith, Christine', 'Sun, Ziheng', 'Sun, Donglian', 'Stanley, Jared', 'Stanley, Calvin', "O'Brien, Kristen", "O'Looney, Jennifer"];
    expect(likelySpellings(names)).toEqual([]);
  });

  test('nicknames, short forms and initials are the same person', () => {
    expect(likelySpellings(['Wolf, Mike', 'Wolf, Michael'])).toEqual([['Wolf, Michael', 'Wolf, Mike']]);
    expect(likelySpellings(['Rice, Matt', 'Rice, Matthew'])).toEqual([['Rice, Matthew', 'Rice, Matt']]);
    expect(likelySpellings(['Smith, Cindy', 'Smith, Cynthia', 'Smith, Christine'])).toEqual([['Smith, Cynthia', 'Smith, Cindy']]);
  });

  test('a bare surname joins only when one person has it', () => {
    expect(likelySpellings(['Rautenberg', 'Rautenberg, Carlos'])).toEqual([['Rautenberg, Carlos', 'Rautenberg']]);
    expect(likelySpellings(['Yang', 'Yang, Chaowei', 'Yang, Ruixin'])).toEqual([]);
  });

  test('a single spelling is not a group', () => {
    expect(likelySpellings(['Zhu, Ziwei', 'Yu, Craig'])).toEqual([]);
  });

  test("does not group unrelated people sharing O', D', De, Van, La or similar surname prefixes", () => {
    const names = [
      "O'Brien, Kristen",
      "O'Connor, K",
      "D'Angelo, Maria",
      "D'Amico, M",
      'De La Cruz, Maria',
      'De Vries, Maria',
      'De, M',
      'Van Der Berg, Jan',
      'Van Dijk, Jan',
      'La Rosa, Anna',
      'La Tour, A',
      'Le, Minh',
      'Le Blanc, M',
      'St. Clair, Mark',
      'St. John, M',
    ];
    expect(likelySpellings(names)).toEqual([]);
  });

  test("still groups real duplicates with apostrophes or compound surname prefixes", () => {
    expect(likelySpellings(["O'Brien, K", 'O’Brien, Kristen'])).toEqual([['O’Brien, Kristen', "O'Brien, K"]]);
    expect(likelySpellings(['De La Cruz, M', 'De La Cruz, Maria'])).toEqual([['De La Cruz, Maria', 'De La Cruz, M']]);
    expect(likelySpellings(['Van Dijk, J', 'Van Dijk, Jan'])).toEqual([['Van Dijk, Jan', 'Van Dijk, J']]);
  });
});
