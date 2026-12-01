import { useMemo, useState } from 'react';
import { useSearchParams, Link as RouterLink } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, Card, FormControlLabel, Grid, Link, Skeleton, Stack, Switch, Typography } from '@mui/material';
import { api } from '../api';
import HomeSearch from '../components/HomeSearch';
import Wrap from '../components/Wrap';
import { MONO } from '../theme';
import { useSchool } from '../components/School';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { pickDepartment, sortDepartments } from '../lib/departments';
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
  const courses = data?.courses || [];
  const [onlyWithSyllabi, setOnlyWithSyllabi] = useState(false);
  const listed = onlyWithSyllabi ? courses.filter((c) => c.hasSyllabi) : courses;
  // Like a ratings list: a first page of courses and a button for the rest, not a wall of 100.
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? listed : listed.slice(0, FIRST_PAGE);
  const hidden = listed.length - shown.length;
  const withSyllabi = courses.filter((c) => c.hasSyllabi).length;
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
  const pick = (d) =>
    setParams({ ...(!gmu && { school: school.key }), ...(!(gmu && d.code === 'CS') && { dept: d.display }) });

  const loaded = !isPending && !error && courses.length > 0;

  return (
    <>
      <Wrap component="section" aria-label="Find a syllabus" sx={{ display: 'flex', pt: { xs: 5, md: 10 }, pb: { xs: 8, md: 10 } }}>
        <Grid container columnSpacing={3} rowSpacing={5} sx={{ width: '100%', alignItems: 'stretch' }}>
          <Grid size={{ xs: 12, md: 8 }} sx={{ display: 'flex', flexDirection: 'column' }}>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2, minHeight: '1.55em' }}>
              {loaded && `${withSyllabi} of ${courses.length} ${current.name} courses have a syllabus here`}
            </Typography>
            <HomeSearch departments={departments} onSubject={pick}>
              <Typography sx={{ fontSize: { xs: 17, md: 20 }, lineHeight: 1.5, color: 'text.secondary', maxWidth: '42ch', mb: 4 }}>
                {gmu
                  ? 'See who taught a course each term, open their syllabus, and compare grading and workload before you register.'
                  : `Browse ${school.short}'s course catalog and the syllabi students have shared.`}
              </Typography>
            </HomeSearch>
            <Box sx={{ mt: 4 }}>
              <Button component={RouterLink} to="/search" variant="outlined">
                Search inside syllabi
              </Button>
            </Box>
          </Grid>
        </Grid>
      </Wrap>

      <Wrap component="section" aria-labelledby="courses-heading" sx={{ pt: { xs: 8, md: 12 }, pb: { xs: 8, md: 12 }, borderTop: 1, borderColor: 'divider' }}>
        <Stack direction={{ xs: 'column', md: 'row' }} sx={{ mb: { xs: 4, md: 6 }, gap: 3, alignItems: { md: 'flex-end' } }}>
          <Box sx={{ flexGrow: 1 }}>
            <Typography id="courses-heading" variant="h2" sx={{ mb: 1.5, scrollMarginTop: 96 }}>
              All {current.name} courses
              {!isPending && !error && (
                <Typography component="span" color="text.secondary" sx={{ display: 'block', fontFamily: MONO, fontSize: 14, letterSpacing: 0, mt: 1.5 }}>
                  {withSyllabi} of {courses.length} have syllabi
                </Typography>
              )}
            </Typography>
            <Typography color="text.secondary" sx={{ maxWidth: '62ch' }}>
              {gmu
                ? "Most syllabi so far are Computer Science, from GMU's old syllabus page. Every other department depends on students."
                : `${school.short} syllabi come from students, so the site starts with ${school.short}'s course catalog.`}{' '}
              <Link component={RouterLink} to="/upload">
                Upload one that&apos;s missing
              </Link>
            </Typography>
          </Box>
          <FormControlLabel
            control={<Switch checked={onlyWithSyllabi} onChange={(e) => setOnlyWithSyllabi(e.target.checked)} />}
            label="Only with syllabi"
            sx={{ mr: 0, flexShrink: 0 }}
          />
        </Stack>

        {error && <Alert severity="error">Couldn&apos;t load courses: {error.message}</Alert>}

        <Grid container spacing={1.5} component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {isPending &&
            Array.from({ length: 8 }, (_, i) => (
              <Grid key={i} component="li" size={{ xs: 12, md: 6 }}>
                <Skeleton variant="rounded" height={72} />
              </Grid>
            ))}
          {shown.map((course) => (
            <Grid key={course.code} component="li" size={{ xs: 12, md: 6 }}>
              <Card sx={{ height: '100%' }}>
                <Box
                  component={RouterLink}
                  to={`/courses/${course.code}`}
                  sx={{ display: 'flex', alignItems: 'center', gap: 2, p: 1.5, height: '100%', color: 'text.primary', textDecoration: 'none' }}
                >
                  <Box
                    sx={{
                      width: 88,
                      flexShrink: 0,
                      py: 1.25,
                      borderRadius: 1,
                      textAlign: 'center',
                      fontFamily: MONO,
                      fontWeight: 600,
                      fontSize: 14,
                      bgcolor: course.hasSyllabi ? 'color-mix(in oklab, var(--mui-palette-primary-main) 14%, transparent)' : 'action.hover',
                      color: course.hasSyllabi ? 'primary.main' : 'text.secondary',
                    }}
                  >
                    {course.display}
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 600, lineHeight: 1.35 }}>{course.title}</Typography>
                    {!course.hasSyllabi && (
                      <Typography variant="body2" color="text.secondary">
                        No syllabi yet
                      </Typography>
                    )}
                  </Box>
                </Box>
              </Card>
            </Grid>
          ))}
        </Grid>
        {hidden > 0 && (
          <Box sx={{ mt: 3, textAlign: 'center' }}>
            <Button variant="outlined" onClick={() => setShowAll(true)}>
              Show all {listed.length} courses
            </Button>
          </Box>
        )}
        {!isPending && !error && courses.length === 0 && <Alert severity="info">No courses listed for {current.name} yet.</Alert>}
        {!isPending && !error && onlyWithSyllabi && courses.length > 0 && listed.length === 0 && (
          <Alert severity="info">
            No {current.name} syllabi yet.{' '}
            <Link component={RouterLink} to="/upload">
              Upload the first one
            </Link>
          </Alert>
        )}
      </Wrap>
    </>
  );
}
