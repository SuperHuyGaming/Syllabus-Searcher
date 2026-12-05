import { schoolOf } from './courses';

const MASON_KOREA_SECTION = /^(?:K\d+|\d+K\d+)$/i;
const ONLINE_SECTION = /(?:DL|NET|ONL)/i;

// Campus or delivery label for a GMU offering when it isn't a regular Fairfax in-person section.
// Section names are GMU's ("K01", "DL1"); other schools' courses get no label.
export function campusOf(offering, courseCode) {
  if (!offering) return null;
  if (courseCode && schoolOf(courseCode) !== 'gmu') return null;
  if (offering.source === 'gmu-masonkorea') return 'Mason Korea';
  const section = String(offering.section || '').trim();
  if (MASON_KOREA_SECTION.test(section)) return 'Mason Korea';
  if (ONLINE_SECTION.test(section)) return 'Online';
  return null;
}
