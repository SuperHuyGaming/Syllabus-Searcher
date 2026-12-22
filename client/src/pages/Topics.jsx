import { useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Chip, InputAdornment, Skeleton, Stack, TextField, Typography } from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { api } from '../api';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { SITE_NAME, usePageMeta } from '../lib/seo';
import { useSchool } from '../components/School';
import { eyebrowAccentSx, eyebrowSx, RADIUS, screenReaderOnlySx } from '../theme';

export default function Topics() {
  const { school } = useSchool();
  const [params] = useSearchParams();
  const schoolKey = params.get('school') || school?.key || DEFAULT_SCHOOL;
  const schoolName = school?.key === schoolKey ? school.name : schoolKey.toUpperCase();
  const schoolQuery = schoolKey !== DEFAULT_SCHOOL ? `?school=${encodeURIComponent(schoolKey)}` : '';

  usePageMeta({
    title: `Topics and tools – ${schoolName} | ${SITE_NAME}`,
    description: 'Browse courses by the topics, programming languages and tools covered in their syllabi.',
    canonical: schoolKey === DEFAULT_SCHOOL ? '/topics' : `/topics?school=${schoolKey}`,
  });

  const { data, isPending, error } = useQuery({
    queryKey: ['topics', schoolKey],
    queryFn: () => api.topics(schoolKey),
    // The server answers "building" on a cold start; ask again shortly.
    refetchInterval: (query) => (query.state.data?.building ? 5000 : false),
  });
  const [filter, setFilter] = useState('');

  const topics = data?.topics || [];
  const q = filter.trim().toLowerCase();
  const visible = q ? topics.filter((t) => t.tag.toLowerCase().includes(q)) : topics;

  return (
    <>
      <Box sx={{ mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>{schoolName} · topics and tools</Typography>
        <Box aria-hidden sx={eyebrowAccentSx} />
        <Typography variant="h2" component="h1" sx={{ mb: 1 }}>
          Topics and tools
        </Typography>
        <Typography color="text.secondary" sx={{ maxWidth: '62ch' }}>
          Browse courses by the subjects, languages and tools mentioned in their syllabi. Only tags that appear in at
          least 3 courses are listed.
        </Typography>
      </Box>

      {isPending && (
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
          {Array.from({ length: 12 }, (_, i) => (
            <Skeleton key={i} variant="rounded" width={110} height={36} sx={{ borderRadius: `${RADIUS.pill}px` }} />
          ))}
        </Stack>
      )}
      {error && <Alert severity="error">{error.message}</Alert>}

      {data?.building && <Alert severity="info">Gathering topics from every syllabus. This takes a few seconds.</Alert>}

      {!isPending && !error && !data?.building && topics.length === 0 && (
        <Alert severity="info">No shared topics or tools are indexed yet for this school.</Alert>
      )}

      {!isPending && !error && topics.length > 0 && (
        <>
          <TextField
            size="small"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter topics and tools"
            sx={{ mb: 2.5, width: { xs: '100%', sm: 340 } }}
            slotProps={{
              htmlInput: { 'aria-label': 'Filter topics and tools' },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" color="action" />
                  </InputAdornment>
                ),
              },
            }}
          />

          <Box role="status" sx={visible.length > 0 ? screenReaderOnlySx : { color: 'text.secondary' }}>
            {q &&
              (visible.length > 0
                ? countLabel(visible.length, 'topic matches', 'topics match')
                : `No topics or tools match “${filter.trim()}”.`)}
          </Box>
          {visible.length > 0 && (
            <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }} aria-label="Topics and tools">
              {visible.map(({ tag, count }) => (
                <Chip
                  key={tag}
                  component={RouterLink}
                  to={`/topics/${encodeURIComponent(tag)}${schoolQuery}`}
                  clickable
                  variant="outlined"
                  label={`${tag} (${count})`}
                  aria-label={`${tag}, ${countLabel(count, 'course')}`}
                  sx={{
                    minHeight: { xs: 44, sm: 34 },
                    px: 0.75,
                    fontSize: '0.9rem',
                    borderRadius: `${RADIUS.pill}px`,
                    '&:hover': { bgcolor: 'surface.soft', borderColor: 'primary.main' },
                  }}
                />
              ))}
            </Stack>
          )}
        </>
      )}
    </>
  );
}
