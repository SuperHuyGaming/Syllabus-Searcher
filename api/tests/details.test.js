const { parseUploadDetails } = require('../src/lib/details');

describe('parseUploadDetails', () => {
  test('a blank section and professor become "All" and "Staff"', () => {
    const d = parseUploadDetails({ course: 'CS 310', term: 'Fall 2024', section: ' ', instructor: '' });
    expect(d.section).toBe('All');
    expect(d.instructor).toBe('Staff');
  });

  test('filled-in values are kept and still validated', () => {
    const d = parseUploadDetails({ course: 'CS 310', term: 'Fall 2024', section: '001', instructor: 'Zhong, Yutao' });
    expect(d).toMatchObject({ section: '001', instructor: 'Zhong, Yutao' });
    expect(() => parseUploadDetails({ course: 'CS 310', term: 'Fall 2024', section: '<b>', instructor: '' })).toThrow('Section');
  });
});
