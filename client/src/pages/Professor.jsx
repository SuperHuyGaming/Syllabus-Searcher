import { Link as RouterLink, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, Card, CardContent, Chip, Link, Skeleton, Stack, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { api } from '../api';
import SyllabusButtons from '../components/SyllabusButtons';
import { groupByTerm } from '../lib/terms';
import { findProfessor } from '../lib/professors';
import { rateMyProfessorsUrl } from '../lib/links';
import { countLabel } from '../lib/plural';
import { professorMeta, usePageMeta } from '../lib/seo';
import { useSchool } from '../components/School';
import { GMU, MONO, SERIF, eyebrowSx } from '../theme';

export default function Professor() {
  const { slug } = useParams();
  const { school } = useSchool();
  const { data, isPending, error } = useQuery({
    queryKey: ['professors', school.key],
    queryFn: () => api.professors(school.key),
  });
  const professor = data ? findProfessor(data.professors, slug) : null;
  usePageMeta(professor ? professorMeta(professor, school) : { title: `Professor · ${school.name}` });

  if (isPending) return <Skeleton variant="rounded" height={240} />;
  if (error) return <Alert severity="error">{error.message}</Alert>;

  if (!professor) return <Alert severity="info">No professor found. They may be listed under a slightly different name.</Alert>;
  const rmpUrl = rateMyProfessorsUrl(professor.name, school.key);

  return (
    <>
      <Button
        component={RouterLink}
        to={school.key === 'gmu' ? '/professors' : `/professors?school=${school.key}`}
        startIcon={<ArrowBackIcon />}
        sx={{ mb: 2 }}
      >
        All professors
      </Button>

      <Box sx={{ borderTop: '3px solid', borderColor: 'text.primary', pt: 2, mb: 3.5 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>{school.name} · professor</Typography>
        <Typography variant="h2" component="h1" sx={{ mb: 1 }}>
          {professor.name}
        </Typography>
        <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            {countLabel(professor.offerings.length, 'syllabus', 'syllabi')} across{' '}
            {countLabel(professor.courses.length, 'course')}
          </Typography>
          {rmpUrl && (
            <Link
              href={rmpUrl}
              target="_blank"
              rel="noopener noreferrer"
              variant="body2"
              sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontWeight: 500 }}
            >
              Rate My Professors <OpenInNewIcon sx={{ fontSize: 15 }} aria-hidden />
            </Link>
          )}
        </Stack>
      </Box>

      <Stack spacing={3}>
        {groupByTerm(professor.offerings).map((group) => (
          <Box key={group.termKey} component="section">
            <Stack direction="row" sx={{ alignItems: 'center', gap: 1.25, mb: 1.25 }}>
              <Box aria-hidden sx={{ width: 4, height: 22, bgcolor: 'secondary.main' }} />
              <Typography variant="h6" component="h2">
                {group.label}
              </Typography>
            </Stack>
            <Stack spacing={1.25}>
              {group.offerings.map((o) => (
                <Card key={o.fileId + o.code + o.section} variant="outlined" sx={{ borderLeft: `3px solid ${GMU.gold}` }}>
                  <CardContent sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', '&:last-child': { pb: 2.5 } }}>
                    <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', flexWrap: 'wrap', mb: 0.5 }}>
                        <Link
                          component={RouterLink}
                          to={`/courses/${o.code}`}
                          sx={{ fontFamily: MONO, fontWeight: 600, fontSize: '0.98rem' }}
                        >
                          {o.display}
                        </Link>
                        <Typography component="span" sx={{ fontFamily: SERIF, fontWeight: 600, fontSize: '1.05rem' }}>
                          {o.title}
                        </Typography>
                      </Stack>
                      <Stack direction="row" spacing={1} sx={{ mt: 0.5, flexWrap: 'wrap', gap: 1 }}>
                        <Chip size="small" label={`Section ${o.section}`} />
                        {o.coInstructors.length > 0 && (
                          <Chip size="small" variant="outlined" label={`With ${o.coInstructors.join(', ')}`} />
                        )}
                      </Stack>
                    </Box>
                    <SyllabusButtons offering={o} />
                  </CardContent>
                </Card>
              ))}
            </Stack>
          </Box>
        ))}
      </Stack>
    </>
  );
}
