export function pluralize(count, singular, plural = `${singular}s`) {
  const isOne = count === 1 || (typeof count === 'string' && count.trim() !== '' && Number(count) === 1);
  return isOne ? singular : plural;
}

export function countLabel(count, singular, plural = `${singular}s`) {
  return `${count} ${pluralize(count, singular, plural)}`;
}

export function syllabusCoverageLabel(withSyllabi, total) {
  return `${withSyllabi} of ${total} ${withSyllabi === 1 ? 'has a syllabus' : 'have syllabi'}`;
}

export function syllabiMentionPrefix(count, capped = false) {
  if (count === 0) return 'No syllabi mention ';
  if (count === 1) return '1 syllabus mentions ';
  return `${count}${capped ? '+' : ''} syllabi mention `;
}
