import { useState } from 'react';
import { Navigate, Link as RouterLink, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, Card, CardContent, Chip, Grid, InputAdornment, Link, Paper, Skeleton, Stack, TextField, Typography } from '@mui/material';
import DescriptionIcon from '@mui/icons-material/Description';
import SearchIcon from '@mui/icons-material/Search';
import { api, syllabusUrl } from '../api';
import Highlight, { searchTerms } from '../components/Highlight';
import { useSchool } from '../components/School';
import { DEFAULT_SCHOOL, displayCourse as display, formatOfferingLabel } from '../lib/courses';
import { syllabiMentionPrefix } from '../lib/plural';
import { usePageMeta } from '../lib/seo';
import { MONO, eyebrowAccentSx, eyebrowSx, goldDotSx, pillSearchButtonSx, pillSearchSx } from '../theme';

const SAMPLE_QUERIES = ['Python', 'Java', 'Gradescope', '"late policy"', 'attendance', 'midterm'];

const SEARCH_TOPICS = [
  { title: 'Languages & tools', examples: 'Python, Java, MATLAB, C++, Gradescope' },
  { title: 'Policies', examples: '"late policy", attendance, AI tools, honor code' },
  { title: 'Assignments & exams', examples: 'midterm, capstone, weekly quiz, lab' },
  { title: 'Textbooks & materials', examples: 'zyBooks, edition, lab manual' },
];

export default function Search() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  const course = params.get('course') || '';
  const [draft, setDraft] = useState(q);
  const [seenQ, setSeenQ] = useState(q);
  if (q !== seenQ) {
    setSeenQ(q);
    setDraft(q);
  }
  const { school, chosen } = useSchool();
  const ready = Boolean(chosen && school);
  usePageMeta(
    ready
      ? {
          title: q ? `Search "${q}" in syllabi · ${school.name}` : `Search inside syllabi · ${school.name}`,
          description: `Full-text search across ${school.short} course syllabi for languages, textbooks, tools, and policies.`,
          canonical: school.key === DEFAULT_SCHOOL ? '/search' : `/search?school=${school.key}`,
        }
      : {}
  );
  const { data, isFetching, error } = useQuery({
    queryKey: ['search', school?.key, q, course],
    queryFn: () => api.search(q, school.key, course),
    enabled: ready && q.trim().length >= 2,
  });
  const terms = searchTerms(q);

  if (!ready) return <Navigate to="/" replace />;

  const runQuery = (value) => {
    const trimmed = value.trim();
    setDraft(value);
    setParams({
      school: school.key, // without it, a shared link sends a first-time visitor to pick a school
      ...(course && { course }),
      ...(trimmed && { q: trimmed }),
    });
  };

  const clearCourse = () => {
    setParams({
      school: school.key,
      ...(q.trim() && { q: q.trim() }),
    });
  };

  return (
    <>
      <Box sx={{ mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>{school.name} · full-text search</Typography>
        <Box aria-hidden sx={eyebrowAccentSx} />
        <Typography variant="h2" component="h1" sx={{ mb: 1 }}>
          Search inside syllabi
        </Typography>
        <Typography color="text.secondary" sx={{ maxWidth: '46rem' }}>
          {course
            ? `Searching inside ${display(course)} syllabi at ${school.short}. Use quotes for an exact phrase.`
            : `Find ${school.short} syllabi that mention a language, textbook, tool or policy. Use quotes for an exact phrase.`}
        </Typography>
        {course && (
          <Box sx={{ mt: 1.5 }}>
            <Chip
              label={`Course: ${display(course)}`}
              aria-label={`Course: ${display(course)}, remove filter`}
              onClick={clearCourse}
              onDelete={clearCourse}
              color="primary"
              variant="outlined"
              sx={{
                height: { xs: 44, sm: 32 },
                // The whole end of the chip removes the filter, not just the 22 px icon.
                '& .MuiChip-deleteIcon': { boxSizing: 'content-box', m: 0, p: { xs: '11px', sm: '5px' } },
              }}
            />
          </Box>
        )}
      </Box>

      <Box
        component="form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          runQuery(draft);
        }}
        sx={{ mb: 3 }}
      >
        <TextField
          fullWidth
          autoFocus
          placeholder='Search syllabi — e.g. Python, "late policy", zyBooks'
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          slotProps={{
            htmlInput: { 'aria-label': 'Search syllabus text' },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon sx={{ color: 'text.secondary' }} />
                </InputAdornment>
              ),
              endAdornment: (
                <InputAdornment position="end">
                  <Button type="submit" variant="contained" sx={pillSearchButtonSx}>
                    Search
                  </Button>
                </InputAdornment>
              ),
            },
          }}
          sx={pillSearchSx}
        />
      </Box>

      {error && <Alert severity="error">{error.message}</Alert>}

      {isFetching && (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' },
            gap: 2,
          }}
        >
          {[0, 1, 2, 3].map((i) => (
            <Paper key={i} variant="outlined" sx={{ p: 2.5 }}>
              <Skeleton width="45%" height={24} />
              <Skeleton width="75%" height={32} sx={{ mb: 1 }} />
              <Skeleton width="100%" />
              <Skeleton width="85%" />
            </Paper>
          ))}
        </Box>
      )}

      {q.trim().length === 1 && (
        <Alert severity="info" sx={{ mb: 2.5 }}>
          Type at least 2 characters to search.
        </Alert>
      )}

      {q.trim().length < 2 && !isFetching && (
        <Grid container spacing={2.5}>
          <Grid size={{ xs: 12, md: 6 }}>
            <Paper variant="outlined" sx={{ p: 2.5, height: '100%' }}>
              <Typography variant="h6" component="h2" sx={{ mb: 0.75 }}>
                Try a quick search
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Search across extracted text from every {school.short} syllabus on file.
              </Typography>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                {SAMPLE_QUERIES.map((sample) => (
                  <Chip key={sample} label={sample} variant="outlined" clickable onClick={() => runQuery(sample)} />
                ))}
              </Stack>
            </Paper>
          </Grid>
          <Grid size={{ xs: 12, md: 6 }}>
            <Paper variant="outlined" sx={{ p: 2.5, height: '100%' }}>
              <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
                What you can search
              </Typography>
              <Box
                sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
                  gap: 1.5,
                }}
              >
                {SEARCH_TOPICS.map((item) => (
                  <Box key={item.title}>
                    <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                      {item.title}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {item.examples}
                    </Typography>
                  </Box>
                ))}
              </Box>
            </Paper>
          </Grid>
        </Grid>
      )}

      {/* Always on the page, so screen readers hear the count when it arrives. */}
      <Box role="status">
        {data && !isFetching && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {syllabiMentionPrefix(data.results.length, data.results.length === 20)}
            <Box component="strong" sx={{ color: 'text.primary' }}>
              {data.query}
            </Box>
          </Typography>
        )}
      </Box>

      {data && !isFetching && (
        <>
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' },
              gap: 2,
              alignItems: 'start',
            }}
          >
            {data.results.map((r) => (
              <Card
                key={r.fileId}
                variant="outlined"
                sx={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <CardContent sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, p: 2.5, '&:last-child': { pb: 2.5 } }}>
                  <Stack
                    direction="row"
                    sx={{
                      alignItems: 'center',
                      gap: 1,
                      flexWrap: 'wrap',
                      pb: 1,
                      mb: 1.25,
                      borderBottom: '1px dashed',
                      borderColor: 'divider',
                    }}
                  >
                    <Box aria-hidden sx={goldDotSx} />
                    {r.codes.map((code) => (
                      <Link
                        key={code}
                        component={RouterLink}
                        to={`/courses/${code}`}
                        sx={{ fontFamily: MONO, fontWeight: 600, fontSize: '0.98rem' }}
                      >
                        {display(code)}
                      </Link>
                    ))}
                  </Stack>

                  <Typography
                    sx={{
                      fontWeight: 600,
                      fontSize: '1.15rem',
                      lineHeight: 1.3,
                      mb: 0.75,
                    }}
                  >
                    {r.title}
                  </Typography>

                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                    {formatOfferingLabel(r.codes.map(display).join(', '), r.termLabel, r.topic)}
                    {r.section ? ` · Section ${r.section}` : ''}
                    {r.instructors?.length ? ` · ${r.instructors.join(', ')}` : ''}
                  </Typography>

                  <Typography variant="body2" sx={{ mb: 2, overflowWrap: 'anywhere', color: 'text.primary', flexGrow: 1 }}>
                    <Highlight text={r.snippet} terms={terms} />
                  </Typography>

                  <Box>
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<DescriptionIcon />}
                      href={syllabusUrl(r.fileId)}
                      target="_blank"
                      rel="noopener"
                      sx={{ minHeight: { xs: 44, sm: 34 } }}
                    >
                      View syllabus
                    </Button>
                  </Box>
                </CardContent>
              </Card>
            ))}
          </Box>
        </>
      )}
    </>
  );
}
