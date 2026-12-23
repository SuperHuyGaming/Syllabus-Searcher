import { Link as RouterLink, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, Card, CardActionArea, CardContent, Skeleton, Stack, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { api } from '../api';
import { coursePath, DEFAULT_SCHOOL } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { SITE_NAME, robotsForError, usePageMeta } from '../lib/seo';
import { useSchool } from '../components/School';
import { eyebrowAccentSx, eyebrowSx, MONO } from '../theme';

export default function Topic() {
  const { tag: rawTag = '' } = useParams();
  const { school } = useSchool();
  const [params] = useSearchParams();
  const schoolKey = params.get('school') || school?.key || DEFAULT_SCHOOL;
  const schoolName = school?.key === schoolKey ? school.name : schoolKey.toUpperCase();
  const schoolQuery = schoolKey !== DEFAULT_SCHOOL ? `?school=${encodeURIComponent(schoolKey)}` : '';

  const { data, isPending, error } = useQuery({
    queryKey: ['topic', schoolKey, rawTag],
    queryFn: () => api.topic(rawTag, schoolKey),
    refetchInterval: (query) => (query.state.data?.building ? 5000 : false),
    enabled: Boolean(rawTag),
  });

  const displayTag = data?.tag || rawTag;
  usePageMeta({
    title: `${displayTag} – ${schoolName} | ${SITE_NAME}`,
    description: `Courses covering ${displayTag} at ${schoolName}.`,
    canonical:
      schoolKey === DEFAULT_SCHOOL
        ? `/topics/${encodeURIComponent(displayTag)}`
        : `/topics/${encodeURIComponent(displayTag)}?school=${schoolKey}`,
    robots: robotsForError(error),
  });

  return (
    <>
      <Button
        component={RouterLink}
        to={`/topics${schoolQuery}`}
        startIcon={<ArrowBackIcon />}
        sx={{ mb: { xs: 1, sm: 2 }, ml: -1, minHeight: { xs: 44, sm: 40 } }}
      >
        All topics and tools
      </Button>

      <Box sx={{ mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>{schoolName} · topic</Typography>
        <Box aria-hidden sx={eyebrowAccentSx} />
        <Typography variant="h2" component="h1" sx={{ mb: 0.75 }}>
          {displayTag}
        </Typography>
        {data && !data.building && (
          <Typography color="text.secondary">{countLabel(data.count, 'course')} with this in their syllabi</Typography>
        )}
      </Box>

      {isPending && (
        <Stack spacing={1.5}>
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} variant="rounded" height={72} />
          ))}
        </Stack>
      )}
      {error && (
        <Alert severity="info">
          {error.status === 404 ? `No courses with at least 3 matches were found for “${rawTag}”.` : error.message}
        </Alert>
      )}

      {data?.building && <Alert severity="info">Gathering topics from every syllabus. This takes a few seconds.</Alert>}

      {data?.courses?.length > 0 && (
        <Stack spacing={1.25}>
          {data.courses.map((c) => (
            <Card key={c.code} variant="outlined">
              <CardActionArea component={RouterLink} to={coursePath(c.code)} sx={{ minHeight: 56 }}>
                <CardContent sx={{ py: 1.5, px: 2, display: 'flex', alignItems: 'baseline', gap: 1.5, flexWrap: 'wrap' }}>
                  <Typography component="span" sx={{ fontFamily: MONO, fontWeight: 600, color: 'primary.main' }}>
                    {c.display}
                  </Typography>
                  {c.title && (
                    <Typography component="span" color="text.primary">
                      {c.title}
                    </Typography>
                  )}
                </CardContent>
              </CardActionArea>
            </Card>
          ))}
        </Stack>
      )}
    </>
  );
}
