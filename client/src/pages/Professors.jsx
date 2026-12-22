import { useState } from 'react';
import { Navigate, Link as RouterLink, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Autocomplete,
  Box,
  Card,
  CardActionArea,
  Chip,
  Grid,
  InputAdornment,
  Paper,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { api } from '../api';
import { matchProfessors, professorPath } from '../lib/professors';
import { DEFAULT_SCHOOL, displayCourse as display } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { SITE_NAME, usePageMeta } from '../lib/seo';
import { useSchool } from '../components/School';
import { MONO, eyebrowAccentSx, eyebrowSx, goldDotSx } from '../theme';

export default function Professors() {
  const { school, chosen } = useSchool();
  const ready = Boolean(chosen && school);
  usePageMeta(
    ready
      ? {
          title: `Professors – ${school.name} | ${SITE_NAME}`,
          description: `Browse every ${school.short} professor with a syllabus on file and the courses they have taught.`,
          canonical: school.key === DEFAULT_SCHOOL ? '/professors' : `/professors?school=${school.key}`,
        }
      : {}
  );
  const { data, isPending, error } = useQuery({
    // The short list (names, courses, syllabus counts) is all this page shows.
    queryKey: ['professor-names', school?.key],
    queryFn: () => api.professorNames(school.key),
    enabled: ready,
  });
  const [query, setQuery] = useState('');
  const navigate = useNavigate();

  if (!ready) return <Navigate to="/" replace />;

  const all = data?.professors || [];
  const professors = matchProfessors(all, query);
  const trimmed = query.trim();

  return (
    <>
      <Box sx={{ mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>{school.name} · directory</Typography>
        <Box aria-hidden sx={eyebrowAccentSx} />
        <Typography variant="h2" component="h1" sx={{ mb: 1 }}>
          Professors
        </Typography>
        <Typography color="text.secondary" sx={{ maxWidth: '46rem' }}>
          Every {school.short} professor with a syllabus on file, and the courses they&apos;ve taught.
        </Typography>
      </Box>

      {/* Type a first or last name; pick a suggestion (click or Enter) to open that professor. */}
      <Paper
        variant="outlined"
        sx={{
          px: 2,
          py: 1.5,
          mb: 3,
          display: 'flex',
          flexDirection: { xs: 'column', sm: 'row' },
          alignItems: { sm: 'center' },
          justifyContent: 'space-between',
          gap: 1.5,
        }}
      >
        <Autocomplete
          freeSolo
          options={all}
          filterOptions={(options, { inputValue }) => (inputValue.trim() ? matchProfessors(options, inputValue, 8) : [])}
          getOptionLabel={(option) => (typeof option === 'string' ? option : option.name)}
          inputValue={query}
          onInputChange={(_, next, reason) => reason !== 'reset' && setQuery(next)}
          onChange={(_, picked) => picked && typeof picked !== 'string' && navigate(professorPath(picked.slug, school.key))}
          renderOption={({ key, ...props }, option) => (
            <Box component="li" key={key} {...props} sx={{ display: 'block !important', borderBottom: 1, borderColor: 'divider' }}>
              <Typography sx={{ fontWeight: 600 }}>{option.name}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ fontFamily: MONO, fontSize: '0.78rem' }} noWrap>
                {option.courses.map(display).join(', ')}
              </Typography>
            </Box>
          )}
          renderInput={(params) => (
            <TextField
              {...params}
              autoFocus
              size="small"
              label="Search by first or last name"
              placeholder="e.g. Ziwei, Zhu, or David Gonzalez"
              slotProps={{
                ...params.slotProps,
                input: {
                  ...(params.slotProps?.input ?? params.InputProps),
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" />
                    </InputAdornment>
                  ),
                },
              }}
            />
          )}
          sx={{ flexGrow: 1, maxWidth: { sm: 480 } }}
        />
        <Typography role="status" variant="body2" color="text.secondary" sx={{ fontWeight: 500, flexShrink: 0 }}>
          {isPending
            ? 'Loading professors…'
            : trimmed
              ? `${countLabel(professors.length, 'professor')} matching`
              : `${countLabel(all.length, 'professor')} on file`}
        </Typography>
      </Paper>

      {error && <Alert severity="error">Couldn&apos;t load professors: {error.message}</Alert>}
      <Grid container spacing={2}>
        {isPending &&
          Array.from({ length: 9 }, (_, i) => (
            <Grid key={i} size={{ xs: 12, sm: 6, md: 4 }}>
              <Skeleton variant="rounded" height={88} />
            </Grid>
          ))}
        {professors.map((p) => (
          <Grid key={p.slug} size={{ xs: 12, sm: 6, md: 4 }}>
            <Card variant="outlined" sx={{ height: '100%' }}>
              <CardActionArea
                component={RouterLink}
                to={professorPath(p.slug, school.key)}
                sx={{
                  p: 2,
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 1,
                }}
              >
                <Stack direction="row" sx={{ width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
                  <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                    <Box aria-hidden sx={goldDotSx} />
                    <Typography sx={{ fontWeight: 600, fontSize: '1.02rem', minWidth: 0 }}>
                      {p.name}
                    </Typography>
                  </Stack>
                  {Number.isFinite(p.syllabi) && (
                    <Chip
                      size="small"
                      variant="outlined"
                      label={countLabel(p.syllabi, 'syllabus', 'syllabi')}
                      sx={{ flexShrink: 0 }}
                    />
                  )}
                </Stack>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ fontFamily: MONO, fontSize: '0.78rem', width: '100%' }}
                  noWrap
                >
                  {p.courses.map(display).join(', ')}
                </Typography>
              </CardActionArea>
            </Card>
          </Grid>
        ))}
      </Grid>
      {!isPending && !error && professors.length === 0 && <Alert severity="info">No professors match “{query}”.</Alert>}
    </>
  );
}
