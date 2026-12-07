import { Link as RouterLink } from 'react-router-dom';
import { Box, ButtonBase, Typography } from '@mui/material';
import { popularSubjects } from '../lib/suggest';
import { countLabel } from '../lib/plural';
import { RADIUS } from '../theme';

// Under a school's search box, before a subject is picked: the subjects with the most syllabi,
// so a first-time visitor sees what's here and has somewhere to start. Real counts only.
export default function PopularSubjects({ school, departments, limit = 9 }) {
  const subjects = popularSubjects(departments.filter((d) => (d.withSyllabi ?? 0) > 0), limit);
  if (subjects.length === 0) return null;
  return (
    <Box component="section" aria-labelledby="popular-subjects-heading">
      <Typography id="popular-subjects-heading" variant="h6" component="h2" sx={{ mb: { xs: 1, sm: 1.5 } }}>
        Subjects with the most syllabi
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
        {subjects.map((d) => (
          <Box component="li" key={d.code} sx={{ minWidth: 0 }}>
            <ButtonBase
              component={RouterLink}
              to={`/?${new URLSearchParams({ school: school.key, dept: d.display })}`}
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
                  {d.name}
                </Typography>
                <Typography variant="body2" color="text.secondary" noWrap>
                  {d.display} · <Box component="span" sx={{ color: 'primary.main', fontWeight: 600 }}>{countLabel(d.withSyllabi, 'course')} with syllabi</Box>
                </Typography>
              </Box>
            </ButtonBase>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
