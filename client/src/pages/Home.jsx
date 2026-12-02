import { useMemo, useState } from 'react';
import { useSearchParams, Link as RouterLink } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActionArea,
  Chip,
  FormControlLabel,
  Grid,
  InputAdornment,
  LinearProgress,
  Link,
  Paper,
  Skeleton,
  Stack,
  Switch,
  TextField,
  Toolbar,
  Tooltip,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { api } from '../api';
import HomeSearch from '../components/HomeSearch';
import Wrap from '../components/Wrap';
import { GMU, MONO, SERIF, eyebrowSx } from '../theme';
import { useSchool } from '../components/School';
import { DEFAULT_SCHOOL, coursePath } from '../lib/courses';
import { pickDepartment, sortDepartments } from '../lib/departments';
import { countLabel, syllabusCoverageLabel } from '../lib/plural';
import { SITE_NAME, usePageMeta } from '../lib/seo';

const FIRST_PAGE = 24;

export default function Home() {
  const [params, setParams] = useSearchParams();
  const { school } = useSchool();
  const { data: deptData } = useQuery({
    queryKey: ['departments', school.key],
    queryFn: () => api.departments(school.key),
  });
  const departments = useMemo(() => sortDepartments(deptData?.departments || []), [deptData]);
  const dept = pickDepartment(departments, school.key, params.get('dept'));
  const { data, isPending, error } = useQuery({
    queryKey: ['courses', dept],
    queryFn: () => api.courses(dept),
    enabled: Boolean(dept),
  });
  const courses = useMemo(() => data?.courses || [], [data]);
  const [onlyWithSyllabi, setOnlyWithSyllabi] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [showAll, setShowAll] = useState(false);

  const normalizedFilter = filterText.trim().toLowerCase();
  const compactFilter = normalizedFilter.replace(/\s+/g, '');
  const listed = useMemo(
    () =>
      courses.filter((c) => {
        if (onlyWithSyllabi && !c.hasSyllabi) return false;
        if (!normalizedFilter) return true;
        return (
          c.display.toLowerCase().includes(normalizedFilter) ||
          c.code.toLowerCase().replace(/\s+/g, '').includes(compactFilter) ||
          c.title.toLowerCase().includes(normalizedFilter)
        );
      }),
    [courses, onlyWithSyllabi, normalizedFilter, compactFilter]
  );

  // Like a ratings list: a first page of courses and a button for the rest, not a wall of 100.
  const shown = showAll ? listed : listed.slice(0, FIRST_PAGE);
  const hidden = listed.length - shown.length;
  const syllabiCourses = useMemo(() => courses.filter((c) => c.hasSyllabi), [courses]);
  const withSyllabi = syllabiCourses.length;
  const coveragePct = courses.length > 0 ? Math.round((withSyllabi / courses.length) * 100) : 0;

  const current = departments.find((d) => d.code === dept) || {
    code: dept || '',
    display: data?.display || '',
    name: data?.name || '',
    withSyllabi,
  };
  const gmu = school.key === DEFAULT_SCHOOL;
  const deptParam = params.get('dept');
  const canonicalParams = new URLSearchParams({
    ...(!gmu && { school: school.key }),
    ...(deptParam && !(gmu && current.display === 'CS') && { dept: current.display || deptParam }),
  });
  const canonical = canonicalParams.size ? `/?${canonicalParams}` : '/';
  usePageMeta({
    title:
      deptParam && current.name
        ? `${current.display} (${current.name}) syllabi · ${school.name}`
        : gmu
          ? `${SITE_NAME} · Past GMU Course Syllabi`
          : `${school.name} Syllabi · ${SITE_NAME}`,
    description:
      deptParam && current.name
        ? `Browse ${current.name} (${current.display}) courses and past syllabi at ${school.name}.`
        : `Find past ${school.name} course syllabi by course, department, term, and professor, or search inside syllabi.`,
    canonical,
  });

  // The address keeps the school and a department other than the default, so links can be shared.
  const pick = (d) => {
    setFilterText('');
    setShowAll(false);
    setParams({ ...(!gmu && { school: school.key }), ...(!(gmu && d.code === 'CS') && { dept: d.display }) });
  };

  const schoolQuery = !gmu ? `?school=${school.key}` : '';
  const searchBase = (q) => `/search?${new URLSearchParams({ ...(gmu ? {} : { school: school.key }), q })}`;
  const featuredCourse = gmu ? { code: 'CS310', display: 'CS 310' } : syllabiCourses[0] || courses[0];
  const quickPicks = [
    ...(featuredCourse ? [{ label: featuredCourse.display, to: coursePath(featuredCourse.code), mono: true }] : []),
    { label: 'Python', to: searchBase('Python') },
    { label: 'Java', to: searchBase('Java') },
    { label: 'Attendance policy', to: searchBase('attendance policy') },
  ];

  return (
    <>
      <Wrap component="section" aria-label="Find a syllabus" sx={{ pt: { xs: 2.5, md: 3.5 }, pb: { xs: 3, md: 4 } }}>
        <Box sx={{ borderTop: '3px solid', borderColor: 'text.primary', pt: 2 }}>
          <Grid container columnSpacing={{ xs: 3, md: 4 }} rowSpacing={3} sx={{ alignItems: 'stretch' }}>
            <Grid size={{ xs: 12, md: 7 }} sx={{ display: 'flex', flexDirection: 'column' }}>
              <Typography sx={{ ...eyebrowSx, mb: 1.25, minHeight: '1.5em', color: 'text.primary' }}>
                {school.name}
                {current.name ? ` · ${current.name}` : ''}
              </Typography>
              <HomeSearch departments={departments} onSubject={pick} quickPicks={quickPicks}>
                <Typography
                  sx={{
                    fontSize: { xs: '1.02rem', md: '1.1rem' },
                    lineHeight: 1.55,
                    color: 'text.secondary',
                    maxWidth: '42rem',
                    mb: 2.5,
                  }}
                >
                  {gmu
                    ? 'See who taught a course each term, open their syllabus, and compare grading and workload before you register.'
                    : `Browse ${school.short}'s course catalog and the syllabi students have shared.`}
                </Typography>
              </HomeSearch>
            </Grid>

            <Grid size={{ xs: 12, md: 5 }} sx={{ display: 'flex' }}>
              <Paper
                variant="outlined"
                sx={{
                  width: '100%',
                  p: { xs: 2.5, sm: 3 },
                  borderTop: `4px solid ${GMU.gold}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="overline" color="text.secondary" sx={{ display: 'block' }}>
                      At a glance
                    </Typography>
                    <Typography variant="h6" component="h2" noWrap>
                      {current.name || 'Department overview'}
                    </Typography>
                  </Box>
                  {(current.display || dept) && (
                    <Chip size="small" variant="outlined" label={current.display || dept} sx={{ fontFamily: MONO }} />
                  )}
                </Stack>

                {isPending ? (
                  <Box sx={{ display: 'grid', gap: 1.5 }}>
                    <Skeleton variant="rounded" height={54} />
                    <Skeleton variant="rounded" height={10} />
                    <Skeleton variant="text" width="75%" />
                  </Box>
                ) : (
                  <>
                    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5 }}>
                      <Box sx={{ p: 1.25, border: 1, borderColor: 'divider', borderRadius: '2px', bgcolor: 'background.default' }}>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          Courses in catalog
                        </Typography>
                        <Typography sx={{ fontFamily: SERIF, fontSize: '1.35rem', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {courses.length}
                        </Typography>
                      </Box>
                      <Box sx={{ p: 1.25, border: 1, borderColor: 'divider', borderRadius: '2px', bgcolor: 'background.default' }}>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          With syllabi
                        </Typography>
                        <Typography sx={{ fontFamily: SERIF, fontSize: '1.35rem', fontWeight: 600, color: 'primary.main', fontVariantNumeric: 'tabular-nums' }}>
                          {withSyllabi}
                        </Typography>
                      </Box>
                    </Box>

                    <Box>
                      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'baseline', mb: 0.75 }}>
                        <Typography variant="body2" color="text.secondary">
                          Syllabus coverage
                        </Typography>
                        <Typography variant="body2" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {coveragePct}%
                        </Typography>
                      </Stack>
                      <LinearProgress variant="determinate" value={coveragePct} aria-label="Syllabus coverage" />
                    </Box>

                    <Box sx={{ flexGrow: 1 }}>
                      {syllabiCourses.length > 0 ? (
                        <>
                          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                            Courses with syllabi
                          </Typography>
                          <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75 }}>
                            {syllabiCourses.slice(0, 6).map((c) => (
                              <Tooltip key={c.code} title={c.title}>
                                <Chip
                                  component={RouterLink}
                                  to={coursePath(c.code)}
                                  label={c.display}
                                  size="small"
                                  clickable
                                  sx={{ fontFamily: MONO, bgcolor: 'surface.soft', color: 'primary.main' }}
                                />
                              </Tooltip>
                            ))}
                            {syllabiCourses.length > 6 && (
                              <Chip
                                component="a"
                                href="#courses-heading"
                                label={`+${syllabiCourses.length - 6} more`}
                                size="small"
                                variant="outlined"
                                clickable
                              />
                            )}
                          </Stack>
                        </>
                      ) : (
                        <Typography variant="body2" color="text.secondary">
                          No syllabi in {current.display || 'this department'} yet.
                        </Typography>
                      )}
                    </Box>
                  </>
                )}

                <Box sx={{ mt: 'auto', pt: 2, borderTop: 1, borderColor: 'divider' }}>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>
                    Search across languages, textbooks, tools, and policies in every {school.short} syllabus.
                  </Typography>
                  <Button
                    component={RouterLink}
                    to={`/search${schoolQuery}`}
                    variant="contained"
                    startIcon={<SearchIcon />}
                    fullWidth
                  >
                    Search inside syllabi
                  </Button>
                </Box>
              </Paper>
            </Grid>
          </Grid>
        </Box>
      </Wrap>

      <Wrap component="section" aria-labelledby="courses-heading" sx={{ pb: { xs: 4, md: 6 } }}>
        <Box sx={{ borderTop: '3px solid', borderColor: 'text.primary', pt: 2.5 }}>
          <Typography variant="overline" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
            {school.short} catalog · {current.display || dept || 'Department'}
          </Typography>
          <Typography id="courses-heading" variant="h2" sx={{ mb: 0.75, scrollMarginTop: 96 }}>
            All {current.name} courses
          </Typography>
          <Typography color="text.secondary" sx={{ maxWidth: '65ch', mb: 2.5 }}>
            {gmu
              ? "Most syllabi so far are Computer Science, from GMU's old syllabus page. Every other department depends on students."
              : `${school.short} syllabi come from students, so the site starts with ${school.short}'s course catalog.`}{' '}
            <Link component={RouterLink} to={`/upload${schoolQuery}`} sx={{ fontWeight: 500 }}>
              Upload one that&apos;s missing
            </Link>
          </Typography>

          <Paper variant="outlined" sx={{ px: 2, py: 1.25, mb: 2.5 }}>
            <Toolbar
              disableGutters
              sx={{
                minHeight: 'auto',
                '@media (min-width:600px)': { minHeight: 'auto' },
                flexWrap: 'wrap',
                gap: 1.5,
                justifyContent: 'space-between',
              }}
            >
              <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 500 }}>
                {isPending || error ? 'Course catalog' : syllabusCoverageLabel(withSyllabi, courses.length)}
                {!isPending && !error && (normalizedFilter || onlyWithSyllabi) && ` · showing ${countLabel(listed.length, 'course')}`}
              </Typography>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                sx={{ gap: 1.5, alignItems: { sm: 'center' }, width: { xs: '100%', sm: 'auto' } }}
              >
                <TextField
                  size="small"
                  label="Filter courses"
                  placeholder="Code or title"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  sx={{ minWidth: { sm: 220 } }}
                  slotProps={{
                    input: {
                      startAdornment: (
                        <InputAdornment position="start">
                          <SearchIcon fontSize="small" />
                        </InputAdornment>
                      ),
                    },
                  }}
                />
                <FormControlLabel
                  control={<Switch checked={onlyWithSyllabi} onChange={(e) => setOnlyWithSyllabi(e.target.checked)} />}
                  label="Only with syllabi"
                  sx={{ mr: 0, flexShrink: 0 }}
                />
              </Stack>
            </Toolbar>
          </Paper>

          {error && <Alert severity="error">Couldn&apos;t load courses: {error.message}</Alert>}

          {(isPending || shown.length > 0) && (
            <Grid container spacing={2}>
              {isPending &&
                Array.from({ length: 6 }, (_, i) => (
                  <Grid key={i} size={{ xs: 12, sm: 6, md: 4 }}>
                    <Skeleton variant="rounded" height={116} />
                  </Grid>
                ))}
              {shown.map((course) => (
                <Grid key={course.code} size={{ xs: 12, sm: 6, md: 4 }}>
                  <Card
                    sx={{
                      height: '100%',
                      borderLeft: course.hasSyllabi ? `3px solid ${GMU.gold}` : undefined,
                    }}
                  >
                    <CardActionArea
                      component={RouterLink}
                      to={coursePath(course.code)}
                      sx={{
                        height: '100%',
                        p: 2.25,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 1.5,
                      }}
                    >
                      <Stack
                        direction="row"
                        sx={{ width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}
                      >
                        <Typography
                          sx={{
                            fontFamily: MONO,
                            fontWeight: 600,
                            fontSize: '0.95rem',
                            color: course.hasSyllabi ? 'primary.main' : 'text.secondary',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {course.display}
                        </Typography>
                        <Chip
                          size="small"
                          variant={course.hasSyllabi ? 'filled' : 'outlined'}
                          label={
                            course.hasSyllabi
                              ? course.syllabusCount != null
                                ? countLabel(course.syllabusCount, 'syllabus', 'syllabi')
                                : 'Has syllabi'
                              : 'No syllabi yet'
                          }
                          sx={
                            course.hasSyllabi
                              ? { bgcolor: 'surface.soft', color: 'primary.main' }
                              : { color: 'text.secondary' }
                          }
                        />
                      </Stack>
                      <Typography
                        sx={{
                          fontFamily: SERIF,
                          fontWeight: 600,
                          fontSize: '1.08rem',
                          lineHeight: 1.3,
                        }}
                      >
                        {course.title}
                      </Typography>
                    </CardActionArea>
                  </Card>
                </Grid>
              ))}
            </Grid>
          )}

          {hidden > 0 && (
            <Box sx={{ mt: 3, textAlign: 'center' }}>
              <Button variant="outlined" onClick={() => setShowAll(true)}>
                Show all {listed.length} courses
              </Button>
            </Box>
          )}
          {!isPending && !error && courses.length === 0 && (
            <Alert severity="info">No courses listed for {current.name} yet.</Alert>
          )}
          {!isPending && !error && courses.length > 0 && listed.length === 0 && (
            <Alert severity="info">
              {normalizedFilter ? (
                <>No {current.name} courses match “{filterText.trim()}”.</>
              ) : (
                <>
                  No {current.name} syllabi yet.{' '}
                  <Link component={RouterLink} to={`/upload${schoolQuery}`}>
                    Upload the first one
                  </Link>
                </>
              )}
            </Alert>
          )}
        </Box>
      </Wrap>
    </>
  );
}
