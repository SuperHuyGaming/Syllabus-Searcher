import { useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, Card, CardContent, Chip, Grid, Link, Paper, Skeleton, Stack, TextField, Typography } from '@mui/material';
import DescriptionIcon from '@mui/icons-material/Description';
import SearchIcon from '@mui/icons-material/Search';
import { api, syllabusUrl } from '../api';
import Highlight, { searchTerms } from '../components/Highlight';
import { useSchool } from '../components/School';
import { DEFAULT_SCHOOL, displayCourse as display, formatOfferingLabel } from '../lib/courses';
import { syllabiMentionPrefix } from '../lib/plural';
import { usePageMeta } from '../lib/seo';
import { GMU, MONO, SERIF, eyebrowSx } from '../theme';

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
  const [draft, setDraft] = useState(q);
  const [seenQ, setSeenQ] = useState(q);
  if (q !== seenQ) {
    setSeenQ(q);
    setDraft(q);
  }
  const { school } = useSchool();
  usePageMeta({
    title: q ? `Search "${q}" in syllabi · ${school.name}` : `Search inside syllabi · ${school.name}`,
    description: `Full-text search across ${school.short} course syllabi for languages, textbooks, tools, and policies.`,
    canonical: school.key === DEFAULT_SCHOOL ? '/search' : `/search?school=${school.key}`,
  });
  const { data, isFetching, error } = useQuery({
    queryKey: ['search', school.key, q],
    queryFn: () => api.search(q, school.key),
    enabled: q.trim().length >= 2,
  });
  const terms = searchTerms(q);

  const runQuery = (value) => {
    const trimmed = value.trim();
    setDraft(value);
    setParams({ ...(school.key !== DEFAULT_SCHOOL && { school: school.key }), ...(trimmed && { q: trimmed }) });
  };

  return (
    <>
      <Box sx={{ borderTop: '3px solid', borderColor: 'text.primary', pt: 2, mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>{school.name} · full-text search</Typography>
        <Typography variant="h2" component="h1" sx={{ mb: 1 }}>
          Search inside syllabi
        </Typography>
        <Typography color="text.secondary" sx={{ maxWidth: '46rem' }}>
          Find {school.short} syllabi that mention a language, textbook, tool or policy. Use quotes for an exact phrase.
        </Typography>
      </Box>

      <Paper
        variant="outlined"
        component="form"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          runQuery(draft);
        }}
        sx={{
          p: { xs: 2, sm: 2.5 },
          mb: 3,
          borderTop: `3px solid ${GMU.gold}`,
          display: 'flex',
          flexDirection: { xs: 'column', sm: 'row' },
          gap: 1.5,
          alignItems: { sm: 'stretch' },
        }}
      >
        <TextField
          fullWidth
          autoFocus
          label="Search syllabus text"
          placeholder='Python, "late policy", zyBooks'
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button type="submit" variant="contained" startIcon={<SearchIcon />} sx={{ flexShrink: 0, px: 3, minHeight: 48 }}>
          Search
        </Button>
      </Paper>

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
            <Paper key={i} variant="outlined" sx={{ p: 2.5, borderLeft: `3px solid ${GMU.gold}` }}>
              <Skeleton width="45%" height={24} />
              <Skeleton width="75%" height={32} sx={{ mb: 1 }} />
              <Skeleton width="100%" />
              <Skeleton width="85%" />
            </Paper>
          ))}
        </Box>
      )}

      {!q.trim() && !isFetching && (
        <Grid container spacing={2.5}>
          <Grid size={{ xs: 12, md: 6 }}>
            <Paper variant="outlined" sx={{ p: 2.5, height: '100%', borderLeft: `3px solid ${GMU.gold}` }}>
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

      {data && !isFetching && (
        <>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {syllabiMentionPrefix(data.results.length, data.results.length === 20)}
            <Box component="strong" sx={{ color: 'text.primary' }}>
              {data.query}
            </Box>
          </Typography>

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
                  borderLeft: `3px solid ${GMU.gold}`,
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <CardContent sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, p: 2.5, '&:last-child': { pb: 2.5 } }}>
                  <Stack
                    direction="row"
                    sx={{
                      alignItems: 'baseline',
                      gap: 1,
                      flexWrap: 'wrap',
                      pb: 1,
                      mb: 1.25,
                      borderBottom: '1px dashed',
                      borderColor: 'divider',
                    }}
                  >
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
                      fontFamily: SERIF,
                      fontWeight: 600,
                      fontSize: '1.2rem',
                      lineHeight: 1.25,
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
