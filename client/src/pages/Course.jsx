import { useMemo, useState } from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Collapse,
  Divider,
  IconButton,
  Link,
  Menu,
  MenuItem,
  Paper,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import SummarizeIcon from '@mui/icons-material/Summarize';
import { api } from '../api';
import SyllabusButtons from '../components/SyllabusButtons';
import SyllabusSummary from '../components/SyllabusSummary';
import ShortText from '../components/ShortText';
import { hasRollup, hasSummary } from '../lib/summary';
import { groupByTerm, instructorsOf } from '../lib/terms';
import { DEFAULT_SCHOOL, deptOf, deptPath, displayCourse, formatOfferingLabel, schoolOf, withoutSchool } from '../lib/courses';
import { useSchool } from '../components/School';
import { professorPath, professorSlug } from '../lib/professors';
import { catalogCourseUrl, rateMyProfessorsUrl, removalRequestUrl } from '../lib/links';
import { countLabel } from '../lib/plural';
import { courseJsonLd, courseMeta, usePageMeta } from '../lib/seo';
import { GMU, MONO, SERIF, eyebrowSx } from '../theme';

const ALL = 'all';
const PLACEHOLDER = /^(staff|all|all instructors|all professors|tba)$/i;

export default function Course() {
  const { code } = useParams();
  const { school } = useSchool();
  const { data: course, isPending, error } = useQuery({ queryKey: ['course', code], queryFn: () => api.course(code) });
  const [term, setTerm] = useState(ALL);
  const [instructor, setInstructor] = useState(ALL);

  const offerings = useMemo(() => course?.offerings || [], [course]);
  const terms = useMemo(() => groupByTerm(offerings), [offerings]);
  const instructors = useMemo(() => instructorsOf(offerings), [offerings]);
  const visible = useMemo(
    () =>
      groupByTerm(
        offerings.filter(
          (o) => (term === ALL || o.termKey === term) && (instructor === ALL || o.instructors.includes(instructor))
        )
      ),
    [offerings, term, instructor]
  );

  usePageMeta(
    course
      ? { ...courseMeta(course, school), jsonLd: courseJsonLd(course, school) }
      : { title: `${displayCourse(code)} syllabus · ${school.name}`, canonical: `/courses/${code}` }
  );

  if (isPending) return <CourseSkeleton />;
  if (error) {
    return (
      <Stack spacing={2}>
        <Alert severity={error.status === 404 ? 'info' : 'error'}>{error.message}</Alert>
        <UploadPrompt code={code} />
      </Stack>
    );
  }

  return (
    <>
      <Button component={RouterLink} to={deptPath(deptOf(course.code))} startIcon={<ArrowBackIcon />} sx={{ mb: 2 }}>
        All {withoutSchool(deptOf(course.code))} courses
      </Button>

      <Box sx={{ borderTop: '3px solid', borderColor: 'text.primary', pt: 2, mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>
          {school.name} · {withoutSchool(deptOf(course.code))}
        </Typography>
        <Typography variant="h2" component="h1" sx={{ mb: 0.5 }}>
          {schoolOf(course.code) !== DEFAULT_SCHOOL && `${school.short} `}
          {course.display}
        </Typography>
        <Typography variant="h4" component="p" color="text.secondary" sx={{ mb: 2 }}>
          {course.title}
        </Typography>
        <CourseDetails course={course} school={school} />
      </Box>

      {offerings.length === 0 ? (
        <Stack spacing={2}>
          <Alert severity="info">No syllabi for {course.display} yet.</Alert>
          <UploadPrompt code={code} first hasOnlineHint={Boolean(course.hasOnlineHint)} />
        </Stack>
      ) : (
        <CourseSyllabi
          code={code}
          display={course.display}
          rollup={course.rollup}
          term={term}
          setTerm={setTerm}
          terms={terms}
          instructor={instructor}
          setInstructor={setInstructor}
          instructors={instructors}
          visible={visible}
        />
      )}
    </>
  );
}

// Credits, a short catalog description (3 sentences, "Show more" for the rest),
// prerequisites and a reference link to the official catalog entry.
function CourseDetails({ course, school }) {
  const catalogUrl = catalogCourseUrl(course.code);
  if (!course.description && !course.credits && !course.prereqs && !catalogUrl) return null;
  const catalogLink = catalogUrl && (
    <Link
      href={catalogUrl}
      target="_blank"
      rel="noopener noreferrer"
      variant="body2"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, whiteSpace: 'nowrap', fontWeight: 500 }}
    >
      Official {school.short} catalog entry <OpenInNewIcon sx={{ fontSize: 15 }} aria-hidden />
    </Link>
  );
  return (
    <Box>
      {course.credits && (
        <Chip
          size="small"
          sx={{ mb: 1.5, bgcolor: 'surface.soft', color: 'primary.main', borderColor: 'transparent' }}
          label={countLabel(course.credits, 'credit')}
        />
      )}
      {course.description ? (
        <ShortText text={course.description} sentences={3} after={catalogLink} sx={{ mb: 1, maxWidth: '68ch' }} />
      ) : (
        catalogLink && <Typography sx={{ mb: 1 }}>{catalogLink}</Typography>
      )}
      {course.prereqs && (
        <Typography variant="body2" color="text.secondary">
          <strong>Prerequisites:</strong> {course.prereqs}
        </Typography>
      )}
    </Box>
  );
}

function CourseSyllabi({ code, display, rollup, term, setTerm, terms, instructor, setInstructor, instructors, visible }) {
  const totalVisible = visible.reduce((sum, g) => sum + g.offerings.length, 0);
  const totalAll = terms.reduce((sum, g) => sum + g.offerings.length, 0);
  const filtered = term !== ALL || instructor !== ALL;

  return (
    <>
      <CourseRollup display={display} record={rollup} />
      <Paper
        variant="outlined"
        sx={{
          px: 2,
          py: 1.25,
          mb: 3,
          display: 'flex',
          flexDirection: { xs: 'column', sm: 'row' },
          alignItems: { sm: 'center' },
          justifyContent: 'space-between',
          gap: 1.5,
        }}
      >
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 500 }}>
            {filtered
              ? `Showing ${totalVisible} of ${countLabel(totalAll, 'syllabus', 'syllabi')}`
              : `${countLabel(totalAll, 'syllabus', 'syllabi')} across ${countLabel(terms.length, 'term')}`}
          </Typography>
          {filtered && (
            <Button
              size="small"
              onClick={() => {
                setTerm(ALL);
                setInstructor(ALL);
              }}
            >
              Reset
            </Button>
          )}
        </Stack>
        <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1.5 }}>
          <TextField select size="small" label="Term" value={term} onChange={(e) => setTerm(e.target.value)} sx={{ minWidth: 165 }}>
            <MenuItem value={ALL}>All terms</MenuItem>
            {terms.map((t) => (
              <MenuItem key={t.termKey} value={t.termKey}>
                {t.label}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Professor"
            value={instructor}
            onChange={(e) => setInstructor(e.target.value)}
            sx={{ minWidth: 200 }}
          >
            <MenuItem value={ALL}>All professors</MenuItem>
            {instructors.map((name) => (
              <MenuItem key={name} value={name}>
                {name}
              </MenuItem>
            ))}
          </TextField>
        </Stack>
      </Paper>

      <Stack spacing={3}>
        {visible.map((group) => (
          <Box key={group.termKey} component="section">
            <Stack direction="row" sx={{ alignItems: 'center', gap: 1.25, mb: 1.25 }}>
              <Box aria-hidden sx={{ width: 4, height: 22, bgcolor: 'secondary.main' }} />
              <Typography variant="h6" component="h2">
                {group.label}
              </Typography>
              <Chip size="small" variant="outlined" label={countLabel(group.offerings.length, 'syllabus', 'syllabi')} />
            </Stack>
            <Card sx={{ borderLeft: `3px solid ${GMU.gold}`, '&:has(a:hover)': { transform: 'none' } }}>
              {group.offerings.map((o, i) => (
                <Box key={o.fileId + o.section}>
                  {i > 0 && <Divider />}
                  <OfferingRow offering={o} courseCode={code} courseDisplay={display} />
                </Box>
              ))}
            </Card>
          </Box>
        ))}
        {visible.length === 0 && <Alert severity="info">No syllabi match those filters.</Alert>}
      </Stack>

      <Box sx={{ mt: 4 }}>
        <UploadPrompt code={code} />
      </Box>
    </>
  );
}

// "Across all professors, CS 310 usually covers...": one AI overview made from the
// summaries of the course's syllabi. Only courses with two or more have one.
function CourseRollup({ display, record }) {
  const [open, setOpen] = useState(false);
  if (!hasRollup(record?.rollup)) return null;
  const { overview } = record.rollup;
  return (
    <Card
      variant="outlined"
      component="section"
      aria-label="Across all syllabi"
      sx={{ mb: 3, borderTop: `4px solid ${GMU.gold}` }}
      data-testid="course-rollup"
    >
      <CardContent sx={{ display: 'grid', gap: 1.25, '&:last-child': { pb: 2.5 } }}>
        <Typography
          variant="subtitle1"
          component="p"
          sx={{ fontFamily: SERIF, fontWeight: 600, fontSize: '1.15rem', display: 'flex', alignItems: 'center', gap: 1 }}
        >
          <SummarizeIcon fontSize="small" color="primary" /> Across all syllabi for {display}
        </Typography>
        {overview && <ShortText text={overview} sentences={4} />}
        <Box>
          <Button
            size="small"
            variant="outlined"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            endIcon={open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
          >
            {open ? 'Less' : 'Topics, grading and differences'}
          </Button>
        </Box>
        <Collapse in={open} unmountOnExit>
          <Divider sx={{ my: 1 }} />
          <SyllabusSummary record={record} hideOverview />
        </Collapse>
      </CardContent>
    </Card>
  );
}

// One syllabus as one row: who taught it (the thing people scan for), then the section in
// plain text, then the actions. Rate My Professors and removal requests sit in the row's menu.
function OfferingRow({ offering: o, courseCode, courseDisplay }) {
  const { school } = useSchool();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(null);
  const summarized = hasSummary(o.summary?.summary);
  const people = o.instructors.filter((name) => !PLACEHOLDER.test(name));
  const removalUrl = removalRequestUrl({
    code: courseCode,
    display: courseDisplay,
    termLabel: o.termLabel,
    section: o.section,
    instructors: o.instructors,
    fileId: o.fileId,
    id: o.id,
  });
  const details = [`Section ${o.section}`, o.source === 'upload' && 'Student upload'].filter(Boolean).join(' · ');
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        flexWrap: 'wrap',
        px: { xs: 2, sm: 2.5 },
        py: 2,
        transition: 'background-color 160ms ease',
        '&:hover': { bgcolor: 'surface.hover' },
      }}
    >
      <Box sx={{ flex: '1 1 0', minWidth: { xs: '100%', sm: 220 } }}>
        {o.topic?.trim() && (
          <Typography variant="subtitle2" color="primary" sx={{ mb: 0.35 }}>
            {formatOfferingLabel(courseDisplay, o.termLabel, o.topic)}
          </Typography>
        )}
        <Typography sx={{ fontFamily: SERIF, fontWeight: 600, fontSize: '1.08rem' }}>
          {o.instructors.map((name, i) => (
            <span key={name}>
              {i > 0 && '; '}
              {PLACEHOLDER.test(name) ? (
                name
              ) : (
                <Link component={RouterLink} to={professorPath(professorSlug(name), school.key)} color="inherit">
                  {name}
                </Link>
              )}
            </span>
          ))}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
          {details}
        </Typography>
      </Box>
      <Stack direction="row" sx={{ gap: { xs: 0.5, sm: 1 }, alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
        {summarized && (
          <Button
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            endIcon={open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
          >
            Summary
          </Button>
        )}
        <SyllabusButtons offering={o} />
        <IconButton aria-label="More options" aria-haspopup="menu" onClick={(e) => setMenu(e.currentTarget)}>
          <MoreVertIcon />
        </IconButton>
        <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
          {people.map((name) => (
            <MenuItem
              key={name}
              component="a"
              href={rateMyProfessorsUrl(name, school.key)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setMenu(null)}
            >
              {name} on Rate My Professors
              <OpenInNewIcon sx={{ fontSize: 15, ml: 1, color: 'text.secondary' }} aria-hidden />
            </MenuItem>
          ))}
          <MenuItem component="a" href={removalUrl} onClick={() => setMenu(null)}>
            I&apos;m the instructor: request removal
          </MenuItem>
        </Menu>
      </Stack>
      {summarized && (
        <Collapse in={open} unmountOnExit sx={{ flexBasis: '100%' }}>
          <Divider sx={{ my: 2 }} />
          <SyllabusSummary record={o.summary} />
        </Collapse>
      )}
    </Box>
  );
}

function UploadPrompt({ code, first, hasOnlineHint }) {
  return (
    <Alert
      severity="success"
      variant="outlined"
      action={
        <Button
          component={RouterLink}
          to={`/upload?${new URLSearchParams({
            course: displayCourse(code),
            ...(schoolOf(code) !== DEFAULT_SCHOOL && { school: schoolOf(code) }),
          })}`}
          color="inherit"
        >
          Upload
        </Button>
      }
    >
      {first
        ? 'Took this course? Upload its syllabus so other students can see it.'
        : 'Have a syllabus for this course that’s missing here? Share it.'}
      {first && hasOnlineHint && (
        <Typography variant="body2" sx={{ mt: 0.5, fontWeight: 500 }}>
          A syllabus for this course was spotted online. Took it? Upload it.
        </Typography>
      )}
    </Alert>
  );
}

// The page's outline while the course loads, so nothing jumps when it arrives.
function CourseSkeleton() {
  return (
    <Box aria-busy="true" aria-label="Loading course">
      <Skeleton width={160} height={36} sx={{ mb: 2 }} />
      <Skeleton width="40%" height={64} />
      <Skeleton width="60%" height={40} sx={{ mb: 3 }} />
      <Skeleton width="100%" />
      <Skeleton width="100%" />
      <Skeleton width="70%" sx={{ mb: 4 }} />
      <Skeleton width={140} height={32} sx={{ mb: 1 }} />
      <Skeleton variant="rounded" height={260} />
    </Box>
  );
}
