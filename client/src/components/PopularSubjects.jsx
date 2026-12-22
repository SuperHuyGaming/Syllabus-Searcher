import { Link as RouterLink } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Box, ButtonBase, Stack, Typography } from '@mui/material';
import { api } from '../api';
import { DEFAULT_SCHOOL, coursePath } from '../lib/courses';
import { popularSubjects } from '../lib/suggest';
import { countLabel } from '../lib/plural';
import { RADIUS } from '../theme';

// Under a school's search box, before a subject is picked: the courses students open most,
// the most requested missing syllabi, and the subjects with the most syllabi. Real data only.
export default function PopularSubjects({ school, departments, limit = 9 }) {
  const subjects = popularSubjects(departments.filter((d) => (d.withSyllabi ?? 0) > 0), limit);
  const { data, isPending: coursesPending } = useQuery({
    queryKey: ['popular-courses', school.key],
    queryFn: () => api.popularCourses(school.key),
    staleTime: 30 * 60 * 1000,
  });
  const { data: requestedData, isPending: requestedPending } = useQuery({
    queryKey: ['requested-courses', school.key],
    queryFn: () => api.requestedCourses(school.key),
    staleTime: 5 * 60 * 1000,
  });
  const courses = data?.courses || [];
  const requested = requestedData?.requests || [];

  // A list shows once the ones above it have loaded (or failed), so nothing is pushed down
  // under a visitor's finger.
  if (coursesPending) return null;
  if (subjects.length === 0 && courses.length === 0 && requested.length === 0) return null;
  return (
    <Stack spacing={{ xs: 3, sm: 4 }}>
      {courses.length > 0 && (
        <StartList
          id="popular-courses-heading"
          title="Courses students open most"
          items={courses.map((c) => ({ key: c.code, to: coursePath(c.code), name: c.display, detail: c.title }))}
        />
      )}
      {requested.length > 0 && (
        <StartList
          id="requested-courses-heading"
          title="Most requested syllabi"
          items={requested.map((c) => ({
            key: c.code,
            to: `/upload?${new URLSearchParams({
              course: c.display,
              ...(school.key !== DEFAULT_SCHOOL && { school: school.key }),
            })}`,
            name: c.display,
            detail: c.title || 'Missing syllabus',
            accent: countLabel(c.count, 'request'),
          }))}
        />
      )}
      {!requestedPending && subjects.length > 0 && (
        <StartList
          id="popular-subjects-heading"
          title="Subjects with the most syllabi"
          items={subjects.map((d) => ({
            key: d.code,
            to: `/?${new URLSearchParams({ school: school.key, dept: d.display })}`,
            name: d.name,
            detail: d.display,
            accent: `${countLabel(d.withSyllabi, 'course')} with syllabi`,
          }))}
        />
      )}
    </Stack>
  );
}

// A titled grid of link rows (name, then a detail line), shared with the course page.
export function StartList({ id, title, items }) {
  return (
    <Box component="section" aria-labelledby={id}>
      <Typography id={id} variant="h6" component="h2" sx={{ mb: { xs: 1, sm: 1.5 } }}>
        {title}
      </Typography>
      <Box
        component="ul"
        sx={{
          listStyle: 'none',
          m: 0,
          p: 0,
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 1fr))' },
          gap: { xs: 1, sm: 1.5 },
        }}
      >
        {items.map((item) => (
          <Box component="li" key={item.key} sx={{ minWidth: 0 }}>
            <ButtonBase
              component={RouterLink}
              to={item.to}
              sx={{
                width: '100%',
                minHeight: 56,
                px: 2,
                py: 1,
                justifyContent: 'flex-start',
                textAlign: 'left',
                border: 1,
                borderColor: 'surface.cardBorder',
                borderRadius: `${RADIUS.sm}px`,
                bgcolor: 'background.paper',
                '&:hover': { borderColor: 'primary.main' },
                '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
              }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontWeight: 600, lineHeight: 1.3 }} noWrap>
                  {item.name}
                </Typography>
                <Typography variant="body2" color="text.secondary" noWrap>
                  {item.detail}
                  {item.accent && (
                    <>
                      {' · '}
                      <Box component="span" sx={{ color: 'primary.main', fontWeight: 600 }}>
                        {item.accent}
                      </Box>
                    </>
                  )}
                </Typography>
              </Box>
            </ButtonBase>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
