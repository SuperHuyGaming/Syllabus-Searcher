import { Link as RouterLink } from 'react-router-dom';
import { Link } from '@mui/material';
import { DEFAULT_SCHOOL, coursePath, normalizeCourse } from '../lib/courses';

const COURSE_CODE_PART = /(\b(?!(?:SAT|ACT|GPA|GRE|TOEFL|IELTS)\b)[A-Z]{2,5}\s+\d{3,4}[A-Za-z]?\b)/g;
const COURSE_CODE_EXACT = /^[A-Z]{2,5}\s+\d{3,4}[A-Za-z]?$/;

// Renders prerequisites text with course codes like "CS 211" linked to /courses/CS211,
// keeping the rest of the text intact.
export default function PrereqText({ text, school = DEFAULT_SCHOOL }) {
  if (!text) return null;
  const parts = String(text).split(COURSE_CODE_PART);
  return (
    <>
      {parts.map((part, i) => {
        if (!COURSE_CODE_EXACT.test(part)) return part;
        const code = normalizeCourse(part, school);
        if (!code) return part;
        return (
          <Link
            key={`${code}-${i}`}
            component={RouterLink}
            to={coursePath(code)}
            underline="always"
            sx={{
              textDecorationColor: 'currentColor',
              textUnderlineOffset: '3px',
              textDecorationThickness: '1px',
              fontWeight: 500,
            }}
          >
            {part}
          </Link>
        );
      })}
    </>
  );
}
