import { useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Card, Link, Typography } from '@mui/material';
import { useSchool } from './School';
import { syllabusUrl } from '../api';
import { compareProfessors, finalExam } from '../lib/compare';
import { schoolOf } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { previewFileId } from '../lib/preview';
import { professorPath, professorSlug } from '../lib/professors';

const FIRST_ROWS = 6;
const COLUMNS = [
  { key: 'final', label: 'Final exam' },
  { key: 'exams', label: 'Other exams' },
  { key: 'homework', label: 'Homework' },
  { key: 'quizzes', label: 'Quizzes' },
  { key: 'projects', label: 'Projects, papers' },
  { key: 'participation', label: 'Participation' },
  { key: 'other', label: 'Everything else' },
];

const NO_FINAL = { none: 'None listed', unclear: 'Unclear' };
const pct = (n) => `${Math.round(n * 10) / 10}%`;

// The preview when the page can show the syllabus, and otherwise a link that opens it.
function openSyllabus(offering, onPreview) {
  const fileId = previewFileId(offering);
  if (fileId) return { onClick: () => onPreview({ fileId, offering }) };
  return { href: syllabusUrl(offering.fileId), target: '_blank', rel: 'noopener' };
}

// How each professor of a course grades, side by side. Shown once two of them have a clear breakdown on file.
export default function CompareProfessors({ code, display, offerings, onPreview }) {
  const { school } = useSchool();
  const [all, setAll] = useState(false);
  const { rows, unclear } = useMemo(() => compareProfessors(offerings), [offerings]);
  if (rows.length === 0) return null;
  const shown = all ? rows : rows.slice(0, FIRST_ROWS);

  return (
    <Card component="section" aria-labelledby="compare-heading" sx={{ mb: { xs: 2, sm: 3 } }}>
      <Box sx={{ px: { xs: 2, sm: 2.5 }, pt: { xs: 2, sm: 2.5 }, pb: 1.5 }}>
        <Typography id="compare-heading" variant="h6" component="h2">
          Compare professors
        </Typography>
        <Typography variant="body2" color="text.secondary">
          What counts toward the grade in {display}, from each professor&apos;s newest syllabus with a clear breakdown.
        </Typography>
      </Box>
      <Box
        role="region"
        aria-labelledby="compare-heading"
        tabIndex={0}
        sx={{ overflowX: 'auto', '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: -2 } }}
      >
        <Box
          component="table"
          sx={{
            width: '100%',
            minWidth: 800,
            // Not "collapse": the lines under the sticky column would vanish while scrolling.
            borderCollapse: 'separate',
            borderSpacing: 0,
            fontSize: '0.9rem',
            '& th, & td': { py: 1.25, px: 1.5, border: 0, borderTop: 1, borderColor: 'divider', textAlign: 'right', verticalAlign: 'top' },
            '& thead th': { color: 'text.secondary', fontWeight: 500, whiteSpace: 'nowrap' },
            '& td': { fontVariantNumeric: 'tabular-nums' },
            // The professor stays in view while a phone scrolls the numbers sideways.
            '& th:first-of-type': {
              position: 'sticky',
              left: 0,
              zIndex: 1,
              textAlign: 'left',
              pl: { xs: 2, sm: 2.5 },
              width: { xs: 150, sm: 220 },
              minWidth: { xs: 150, sm: 220 },
              bgcolor: 'background.paper',
            },
          }}
        >
          <thead>
            <tr>
              <th scope="col">Professor</th>
              {COLUMNS.map(({ key, label }) => (
                <th key={key} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ instructors, termLabel, fileId, offering, weights }) => (
              <tr key={`${fileId}-${instructors[0]}`}>
                <Box component="th" scope="row" sx={{ fontWeight: 500 }}>
                  {instructors.map((name) => (
                    <Box key={name}>
                      <Link component={RouterLink} to={professorPath(professorSlug(name), school?.key || schoolOf(code))}>
                        {name}
                      </Link>
                    </Box>
                  ))}
                  {/* A special-topics course: each professor teaches something else. */}
                  {offering.topic?.trim() && (
                    <Typography variant="body2" color="text.secondary">
                      {offering.topic}
                    </Typography>
                  )}
                  <Button
                    size="small"
                    {...openSyllabus(offering, onPreview)}
                    aria-label={`Open the ${termLabel} syllabus of ${instructors[0]}`}
                    sx={{ ml: -0.75, px: 0.75, minHeight: { xs: 44, sm: 30 }, fontWeight: 400 }}
                  >
                    {termLabel}
                  </Button>
                </Box>
                {COLUMNS.map(({ key }) => (
                  <Box component="td" key={key} sx={{ color: weights[key] ? 'text.primary' : 'text.secondary' }}>
                    {weights[key] ? pct(weights[key]) : (key === 'final' && NO_FINAL[finalExam(weights)]) || <span aria-label="none">–</span>}
                  </Box>
                ))}
              </tr>
            ))}
          </tbody>
        </Box>
      </Box>
      <Box sx={{ px: { xs: 2, sm: 2.5 }, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
        {rows.length > FIRST_ROWS && (
          <Button size="small" onClick={() => setAll(!all)} aria-expanded={all} sx={{ ml: -0.75, mb: 0.5, minHeight: { xs: 44, sm: 34 } }}>
            {all ? 'Show fewer' : `Show all ${rows.length} professors`}
          </Button>
        )}
        <Typography variant="body2" color="text.secondary">
          Read from the syllabi automatically and may change each term, so check the syllabus before you decide.
          {rows.some(({ weights }) => finalExam(weights) === 'unclear') &&
            ' "Unclear" means a final exam may be counted under another column.'}
          {unclear > 0 && ` ${countLabel(unclear, 'professor')} left out: no clear breakdown on file.`}
        </Typography>
      </Box>
    </Card>
  );
}
