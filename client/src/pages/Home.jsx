import { useEffect, useMemo, useRef, useState } from 'react';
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
import CheckIcon from '@mui/icons-material/Check';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import SearchIcon from '@mui/icons-material/Search';
import { api } from '../api';
import HomeSearch, { HeroCollapse } from '../components/HomeSearch';
import LandingHero from '../components/LandingHero';
import PopularSubjects from '../components/PopularSubjects';
import Wrap from '../components/Wrap';
import { MONO, RADIUS, eyebrowAccentSx, eyebrowSx, goldDotSx } from '../theme';
import { useSchool } from '../components/School';
import { DEFAULT_SCHOOL, coursePath, isLiveSchool } from '../lib/courses';
import { pickDepartment, sortDepartments } from '../lib/departments';
import { countLabel, syllabusCoverageLabel } from '../lib/plural';
import { SITE_NAME, usePageMeta } from '../lib/seo';
import { isKnownTerm, termLabel } from '../lib/terms';

const FIRST_PAGE = 24;
const LEVELS = ['100-200', '300-400', '500+'];

function courseNumber(course) {
  const match = String(course.display || course.code).match(/(\d+)/);
  return match ? parseInt(match[1], 10) : null;
}

function matchesLevel(course, level) {
  if (!level) return true;
  const num = courseNumber(course);
  if (num === null) return false;
  if (level === '100-200') return num < 300; // 0xx courses (e.g. LAW 011) count as lower level
  if (level === '300-400') return num >= 300 && num < 500;
  if (level === '500+') return num >= 500;
  return true;
}

export default function Home() {
  const [params, setParams] = useSearchParams();
  const { school, chosen } = useSchool();
  // Plain "/" is always the landing that asks for the school (the logo goes there);
  // a school's page is "/?school=gmu", and "/?dept=CS" still means GMU's CS for old links.
  const onLanding = !params.get('school') && !params.get('dept');
  const ready = Boolean(chosen && school) && !onLanding;
  const { data: deptData, error: deptError } = useQuery({
    queryKey: ['departments', school?.key],
    queryFn: () => api.departments(school.key),
    enabled: ready,
  });
  const departments = useMemo(() => sortDepartments(deptData?.departments || []), [deptData]);
  const dept = pickDepartment(departments, school?.key, params.get('dept'));
  const { data, isPending, error } = useQuery({
    queryKey: ['courses', dept],
    queryFn: () => api.courses(dept),
    enabled: ready && Boolean(dept) && Boolean(params.get('dept')),
  });
  const courses = useMemo(() => data?.courses || [], [data]);
  const [onlyWithSyllabi, setOnlyWithSyllabi] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [showAll, setShowAll] = useState(false);
  // The filter was typed for one subject's courses, however the visitor gets to the next one.
  const subject = `${school?.key} ${params.get('dept')}`;
  const [seenSubject, setSeenSubject] = useState(subject);
  if (subject !== seenSubject) {
    setSeenSubject(subject);
    setFilterText('');
    setShowAll(false);
  }
  const [copiedLink, setCopiedLink] = useState(false);
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [searchMode, setSearchMode] = useState('subject');
  const [phoneSearchActive, setPhoneSearchActive] = useState(false);
  const searchInputRef = useRef(null);

  const rawLevel = params.get('level') || '';
  const level = LEVELS.includes(rawLevel) ? rawLevel : '';
  const missingOnly = params.get('missing') === '1';

  useEffect(() => {
    if (!copiedLink) return undefined;
    const timer = window.setTimeout(() => setCopiedLink(false), 2500);
    return () => window.clearTimeout(timer);
  }, [copiedLink]);

  const normalizedFilter = filterText.trim().toLowerCase();
  const compactFilter = normalizedFilter.replace(/\s+/g, '');
  const listed = useMemo(
    () =>
      courses.filter((c) => {
        if (missingOnly && c.hasSyllabi) return false;
        if (!missingOnly && onlyWithSyllabi && !c.hasSyllabi) return false;
        if (!matchesLevel(c, level)) return false;
        if (!normalizedFilter) return true;
        return (
          c.display.toLowerCase().includes(normalizedFilter) ||
          c.code.toLowerCase().replace(/\s+/g, '').includes(compactFilter) ||
          c.title.toLowerCase().includes(normalizedFilter)
        );
      }),
    [courses, missingOnly, onlyWithSyllabi, level, normalizedFilter, compactFilter]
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
  const gmu = school?.key === DEFAULT_SCHOOL;
  const deptParam = params.get('dept');
  const canonicalParams = new URLSearchParams({
    ...(ready && !gmu && { school: school.key.toLowerCase() }),
    ...(deptParam && { dept: current.display || deptParam }),
  });
  const canonical = canonicalParams.size ? `/?${canonicalParams}` : '/';
  usePageMeta({
    title: !ready
      ? `${SITE_NAME} · Find a syllabus at your school`
      : deptParam && current.name
        ? `${current.display} (${current.name}) syllabi – ${school.name} | ${SITE_NAME}`
        : gmu
          ? `${SITE_NAME} · Past GMU Course Syllabi`
          : `${school.name} Syllabi | ${SITE_NAME}`,
    description: !ready
      ? 'Find past university course syllabi by course, department, term, and professor.'
      : deptParam && current.name
        ? `Browse ${current.name} (${current.display}) courses and past syllabi at ${school.name}.`
        : `Find past ${school.name} course syllabi by course, department, term, and professor.`,
    canonical: ready ? canonical : '/',
  });

  if (!ready) {
    return <LandingHero />;
  }

  // The address keeps the school and a department other than the default, so links can be shared.
  const pick = (d) => setParams({ school: school.key, dept: d.display });

  // The panel and the course list belong to a picked subject: they show once one is picked,
  // and step aside while the visitor is choosing a different school (Rate My Professors style).
  const showSubject = Boolean(deptParam) && searchMode === 'subject';
  const changeSubject = () => {
    setParams({ school: school.key });
    setFocusTrigger((n) => n + 1);
  };

  const toggleLevel = (next) => {
    setShowAll(false);
    const nextParams = new URLSearchParams(params);
    if (level === next) nextParams.delete('level');
    else nextParams.set('level', next);
    setParams(nextParams, { replace: true });
  };

  const copyShareLink = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setCopiedLink('failed');
      return;
    }
    navigator.clipboard.writeText(window.location.href).then(
      () => setCopiedLink(true),
      () => setCopiedLink('failed'),
    );
  };

  const schoolQuery = !gmu ? `?school=${school.key}` : '';
  const deptDisplay = current.display || deptParam;
  const missingDeptPath = deptDisplay
    ? `/?${new URLSearchParams({ school: school.key, dept: deptDisplay, missing: '1' })}`
    : '';
  const allDeptPath = deptDisplay
    ? `/?${new URLSearchParams({ school: school.key, dept: deptDisplay })}`
    : '';

  return (
    <>
      <Wrap
        component="section"
        aria-label="Find a syllabus"
        sx={{
          pt: { xs: phoneSearchActive ? 1 : 1.5, md: 3.5 },
          pb: { xs: 2, md: 4 },
          transition: { xs: 'padding-top 180ms cubic-bezier(0.2, 0, 0, 1)', sm: 'none' },
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
        }}
      >
        <Box>
          <Grid container columnSpacing={{ xs: 3, md: 4 }} rowSpacing={{ xs: 2, md: 3 }} sx={{ alignItems: 'stretch' }}>
            <Grid size={{ xs: 12, md: showSubject ? 7 : 9 }} sx={{ display: 'flex', flexDirection: 'column' }}>
              <HeroCollapse collapsed={phoneSearchActive}>
                <Typography sx={{ ...eyebrowSx, mb: { xs: 0.5, sm: 1 }, minHeight: '1.5em', color: 'text.primary' }}>
                  {school.name}
                  {showSubject && current.name ? ` · ${current.name}` : ''}
                </Typography>
                <Box aria-hidden sx={{ ...eyebrowAccentSx, mb: { xs: 1, sm: 1.5 } }} />
              </HeroCollapse>
              <HomeSearch
                departments={departments}
                onSubject={pick}
                onModeChange={setSearchMode}
                onPhoneFocusChange={setPhoneSearchActive}
                inputRef={searchInputRef}
                focusTrigger={focusTrigger}
                compact={showSubject}
              >
                <Typography
                  sx={{
                    display: { xs: showSubject ? 'none' : 'block', sm: 'block' },
                    fontSize: { xs: '1.02rem', md: '1.1rem' },
                    lineHeight: 1.55,
                    color: 'text.secondary',
                    maxWidth: '42rem',
                    mb: { xs: 2, sm: 2.5 },
                  }}
                >
                  {gmu
                    ? 'See who taught a course each term, open their syllabus, and compare grading and workload before you register.'
                    : `Browse ${school.short}'s course catalog and the syllabi students have shared.`}
                </Typography>
                {!isLiveSchool(school.key) && (
                  <Alert severity="info" variant="outlined" sx={{ mb: 2.5, maxWidth: '42rem' }}>
                    <strong>{school.short} is coming soon.</strong> We&apos;re still adding {school.name}&apos;s syllabi. Stay tuned!
                    Have one from a class you took?{' '}
                    <Link component={RouterLink} to={`/upload${schoolQuery}`} sx={{ fontWeight: 500 }}>
                      Upload it
                    </Link>{' '}
                    and it&apos;ll be among the first.
                  </Alert>
                )}
                {deptError && (
                  <Alert severity="error" sx={{ mt: 2, maxWidth: '42rem' }}>
                    Couldn&apos;t load subjects. Refresh the page to try again.
                  </Alert>
                )}
              </HomeSearch>
            </Grid>

            {showSubject && (
            <Grid size={{ xs: 12, md: 5 }} sx={{ display: 'flex' }}>
              <Paper
                variant="outlined"
                sx={{
                  width: '100%',
                  p: { xs: 2, sm: 3 },
                  display: 'flex',
                  flexDirection: 'column',
                  gap: { xs: 1.5, sm: 2 },
                }}
              >
                <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                  <Stack direction="row" sx={{ alignItems: 'center', gap: 1, minWidth: 0, flexWrap: 'wrap' }}>
                    <Typography variant="h6" component="h2">
                      At a glance: {current.name || 'Department'}
                    </Typography>
                    {(current.display || dept) && (
                      <Chip size="small" variant="outlined" label={current.display || dept} sx={{ fontFamily: MONO }} />
                    )}
                  </Stack>
                  <Button
                    size="small"
                    variant="text"
                    onClick={changeSubject}
                    sx={{ px: 0.75, ml: { xs: -0.75, sm: 0 }, py: 0.25, minHeight: { xs: 44, sm: 30 }, minWidth: 'auto', fontWeight: 500, flexShrink: 0 }}
                  >
                    Change subject
                  </Button>
                </Stack>

                {isPending ? (
                  <Box sx={{ display: 'grid', gap: 1.5 }}>
                    <Skeleton variant="rounded" height={54} />
                    <Skeleton variant="rounded" height={10} />
                    <Skeleton variant="text" width="75%" />
                  </Box>
                ) : error ? (
                  <Alert severity="error">Couldn&apos;t load this summary. Refresh the page to try again.</Alert>
                ) : (
                  <>
                    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: { xs: 1, sm: 1.5 } }}>
                      <Box
                        sx={(t) => ({
                          p: { xs: 1, sm: 1.25 },
                          border: 1,
                          borderColor: 'surface.cardBorder',
                          borderRadius: `${RADIUS.sm}px`,
                          bgcolor: 'surface.subtle',
                          ...t.applyStyles('dark', { bgcolor: 'background.default' }),
                        })}
                      >
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          Courses in catalog
                        </Typography>
                        <Typography sx={{ fontSize: '1.35rem', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {courses.length}
                        </Typography>
                      </Box>
                      <Box
                        sx={(t) => ({
                          p: { xs: 1, sm: 1.25 },
                          border: 1,
                          borderColor: 'surface.cardBorder',
                          borderRadius: `${RADIUS.sm}px`,
                          bgcolor: 'surface.subtle',
                          ...t.applyStyles('dark', { bgcolor: 'background.default' }),
                        })}
                      >
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          With syllabi
                        </Typography>
                        <Typography sx={{ fontSize: '1.35rem', fontWeight: 600, color: 'primary.main', fontVariantNumeric: 'tabular-nums' }}>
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

                    <Box>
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

                <Stack
                  direction="row"
                  sx={{
                    pt: { xs: 1, sm: 2 },
                    borderTop: 1,
                    borderColor: 'divider',
                    flexWrap: 'wrap',
                    columnGap: 2,
                    rowGap: 0.5,
                    alignItems: 'center',
                  }}
                >
                  <Link
                    component={RouterLink}
                    to={`/upload${schoolQuery}`}
                    variant="body2"
                    sx={{ fontWeight: 500, display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
                  >
                    Upload a syllabus that&apos;s missing
                  </Link>
                  {!missingOnly && missingDeptPath && (
                    <Link
                      component={RouterLink}
                      to={missingDeptPath}
                      variant="body2"
                      sx={{ fontWeight: 500, display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
                    >
                      Help fill this department
                    </Link>
                  )}
                </Stack>
              </Paper>
            </Grid>
            )}
          </Grid>
        </Box>
      </Wrap>

      {!showSubject && searchMode === 'subject' && !phoneSearchActive && (
        <Wrap sx={{ pb: { xs: 3, md: 6 } }}>
          <PopularSubjects school={school} departments={departments} />
        </Wrap>
      )}

      {showSubject && (
      <Wrap component="section" aria-labelledby="courses-heading" sx={{ pb: { xs: 3, md: 6 } }}>
        <Box sx={{ pt: { xs: 0, sm: 1 } }}>
          <Typography variant="overline" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
            {school.short} catalog · {current.display || dept || 'Department'}
          </Typography>
          <Typography id="courses-heading" variant="h2" sx={{ mb: 0.75, scrollMarginTop: 96 }}>
            {missingOnly ? `Missing syllabi in ${current.name}` : `All ${current.name} courses`}
          </Typography>
          {missingOnly ? (
            <Stack spacing={1.5} sx={{ mb: { xs: 1.5, sm: 2.5 } }}>
              <Typography color="text.secondary" sx={{ maxWidth: '65ch' }}>
                Share this page with your major&apos;s club, GroupMe, or Discord so students can upload past syllabi for courses that still have none.
              </Typography>
              <Stack direction="row" sx={{ gap: 1.5, flexWrap: 'wrap', alignItems: 'center' }}>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={copiedLink ? <CheckIcon /> : <ContentCopyIcon />}
                  onClick={copyShareLink}
                  sx={{ minHeight: { xs: 44, sm: 36 } }}
                >
                  <span aria-live="polite">
                    {copiedLink === true ? 'Link copied' : copiedLink === 'failed' ? "Couldn't copy — copy the address bar" : 'Copy link'}
                  </span>
                </Button>
                <Link
                  component={RouterLink}
                  to={allDeptPath}
                  variant="body2"
                  sx={{ fontWeight: 500, display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
                >
                  Show all {deptDisplay} courses
                </Link>
              </Stack>
            </Stack>
          ) : (
            <Typography color="text.secondary" sx={{ maxWidth: '65ch', mb: { xs: 1.5, sm: 2.5 } }}>
              {gmu
                ? "Most syllabi so far are Computer Science, from GMU's old syllabus page. Every other department depends on students."
                : `${school.short} syllabi come from students, so the site starts with ${school.short}'s course catalog.`}{' '}
              <Link component={RouterLink} to={`/upload${schoolQuery}`} sx={{ fontWeight: 500 }}>
                Upload one that&apos;s missing
              </Link>
            </Typography>
          )}

          <Paper variant="outlined" sx={{ px: { xs: 1.5, sm: 2 }, py: { xs: 1.25, sm: 1.5 }, mb: { xs: 1.5, sm: 2.5 } }}>
            <Toolbar
              disableGutters
              sx={{
                minHeight: 'auto',
                '@media (min-width:600px)': { minHeight: 'auto' },
                flexWrap: 'wrap',
                gap: { xs: 1, sm: 1.5 },
                justifyContent: 'space-between',
              }}
            >
              <Typography role="status" variant="body2" color="text.secondary" sx={{ fontWeight: 500 }}>
                {isPending || error
                  ? 'Course catalog'
                  : missingOnly
                    ? `${countLabel(courses.length - withSyllabi, 'course')} missing a syllabus`
                    : syllabusCoverageLabel(withSyllabi, courses.length)}
                {!isPending && !error && (normalizedFilter || (!missingOnly && onlyWithSyllabi) || level) && ` · showing ${countLabel(listed.length, 'course')}`}
              </Typography>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                sx={{ gap: { xs: 0.75, sm: 1.5 }, alignItems: { sm: 'center' }, width: { xs: '100%', sm: 'auto' }, flexWrap: 'wrap' }}
              >
                <TextField
                  size="small"
                  label="Filter courses"
                  placeholder="Code or title"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  sx={{ minWidth: { sm: 220 }, '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 'auto' } } }}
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
                <Stack direction="row" role="group" aria-label="Course level" sx={{ gap: 0.75, flexWrap: 'wrap', alignItems: 'center' }}>
                  {LEVELS.map((lvl) => {
                    const selected = level === lvl;
                    return (
                      <Chip
                        key={lvl}
                        label={lvl}
                        clickable
                        size="small"
                        variant={selected ? 'filled' : 'outlined'}
                        color={selected ? 'primary' : 'default'}
                        aria-pressed={selected}
                        onClick={() => toggleLevel(lvl)}
                        sx={{ minHeight: { xs: 36, sm: 28 } }}
                      />
                    );
                  })}
                </Stack>
                {!missingOnly && (
                  <FormControlLabel
                    control={<Switch checked={onlyWithSyllabi} onChange={(e) => setOnlyWithSyllabi(e.target.checked)} />}
                    label="Only with syllabi"
                    sx={{ mr: 0, flexShrink: 0, minHeight: { xs: 44, sm: 'auto' } }}
                  />
                )}
              </Stack>
            </Toolbar>
          </Paper>

          {error && <Alert severity="error">Couldn&apos;t load courses. Refresh the page to try again.</Alert>}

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
                      bgcolor: course.hasSyllabi ? 'surface.cardTint' : undefined,
                    }}
                  >
                    <CardActionArea
                      component={RouterLink}
                      to={
                        missingOnly
                          ? `/upload?${new URLSearchParams({
                              course: course.display,
                              ...(!gmu && { school: school.key }),
                            })}`
                          : coursePath(course.code)
                      }
                      sx={{
                        height: '100%',
                        p: 2.25,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        justifyContent: 'flex-start',
                        gap: 1.5,
                      }}
                    >
                      <Stack
                        direction="row"
                        sx={{ width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}
                      >
                        <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                          {course.hasSyllabi && <Box aria-hidden sx={goldDotSx} />}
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
                        </Stack>
                        <Chip
                          size="small"
                          variant={course.hasSyllabi ? 'filled' : 'outlined'}
                          label={
                            course.hasSyllabi
                              ? course.syllabusCount != null
                                ? countLabel(course.syllabusCount, 'syllabus', 'syllabi')
                                : 'Has syllabi'
                              : missingOnly
                                ? 'Upload syllabus'
                                : 'No syllabi yet'
                          }
                          sx={
                            course.hasSyllabi
                              ? { bgcolor: 'surface.goldSoft', color: 'surface.goldInk' }
                              : { color: 'text.secondary' }
                          }
                        />
                      </Stack>
                      <Typography
                        sx={{
                          fontWeight: 600,
                          fontSize: '1.05rem',
                          lineHeight: 1.35,
                        }}
                      >
                        {course.title}
                      </Typography>
                      {course.hasSyllabi && isKnownTerm(course.latestTermKey) && (
                        <Typography variant="caption" color="text.secondary" sx={{ mt: 'auto' }}>
                          Latest: {course.latestTermLabel || termLabel(course.latestTermKey)}
                        </Typography>
                      )}
                    </CardActionArea>
                  </Card>
                </Grid>
              ))}
            </Grid>
          )}

          {hidden > 0 && (
            <Box sx={{ mt: { xs: 2, sm: 3 }, textAlign: 'center' }}>
              <Button variant="outlined" onClick={() => setShowAll(true)} sx={{ minHeight: { xs: 44, sm: 40 } }}>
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
              ) : missingOnly && !level ? (
                <>Every {current.name} course has at least one syllabus.</>
              ) : level ? (
                <>No {current.name} {level} courses{missingOnly ? ' missing a syllabus' : onlyWithSyllabi ? ' with syllabi' : ''} yet.</>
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
      )}
    </>
  );
}
