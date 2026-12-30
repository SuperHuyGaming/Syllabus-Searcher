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
  Link,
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
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import SummarizeIcon from '@mui/icons-material/Summarize';
import { api } from '../api';
import AskCourse from '../components/AskCourse';
import CompareProfessors from '../components/CompareProfessors';
import OfferingRow from '../components/OfferingRow';
import PdfPreviewDialog from '../components/PdfPreviewDialog';
import PrereqText from '../components/PrereqText';
import RequestSyllabus from '../components/RequestSyllabus';
import ShareButton from '../components/ShareButton';
import { StartList } from '../components/PopularSubjects';
import GradingMix from '../components/GradingMix';
import SyllabusSummary from '../components/SyllabusSummary';
import ShortText from '../components/ShortText';
import { campusOf } from '../lib/campus';
import { hasRollup } from '../lib/summary';
import { groupByTerm, instructorsOf, isKnownTerm, isTermOlderThanYears } from '../lib/terms';
import { DEFAULT_SCHOOL, deptOf, deptPath, displayCourse, schoolOf, withoutSchool } from '../lib/courses';
import { useSchool } from '../components/School';
import { catalogCourseUrl } from '../lib/links';
import { countLabel } from '../lib/plural';
import { SITE_NAME, courseJsonLd, courseMeta, robotsForError, usePageMeta } from '../lib/seo';
import { RADIUS, eyebrowAccentSx, eyebrowSx, goldDotSx } from '../theme';

const ALL = 'all';

// The catalog marks a minimum grade after a course, like "CS 211 (C)".
const GRADE_MARK = /\([A-Z]{1,2}[+-]?\)/;

function GradeNote() {
  return (
    <Typography variant="caption" color="text.secondary" component="p">
      A letter in parentheses is the minimum grade needed, like (C) for a C or better.
    </Typography>
  );
}

// Each course gets its own page state: going from one to another starts without the first one's
// filters and preview.
export default function Course() {
  const { code } = useParams();
  return <CoursePage key={code} code={code} />;
}

function CoursePage({ code }) {
  const { school } = useSchool();
  const { data: course, isPending, error } = useQuery({ queryKey: ['course', code], queryFn: () => api.course(code) });
  const [term, setTerm] = useState(ALL);
  const [instructor, setInstructor] = useState(ALL);
  const [preview, setPreview] = useState(null);

  const offerings = useMemo(() => course?.offerings || [], [course]);
  const terms = useMemo(() => groupByTerm(offerings), [offerings]);
  const instructors = useMemo(() => instructorsOf(offerings), [offerings]);
  const visible = useMemo(
    () =>
      groupByTerm(
        offerings.filter(
          (o) => (term === ALL || o.termKey === term) && (instructor === ALL || (o.instructors || []).includes(instructor))
        )
      ),
    [offerings, term, instructor]
  );

  usePageMeta(
    course
      ? { ...courseMeta(course, school), jsonLd: courseJsonLd(course, school) }
      : {
          title: `${displayCourse(code)} syllabus – ${school?.name || schoolOf(code).toUpperCase()} | ${SITE_NAME}`,
          canonical: `/courses/${code}`,
          robots: robotsForError(error),
        }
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

  // With our own summary of the syllabi, it leads the page and the catalog's description is
  // left to the official catalog link; the catalog's prerequisites follow the summary.
  const summarized = offerings.length > 0 && hasRollup(course.rollup?.rollup);
  const latestTerm = terms[0] && isKnownTerm(terms[0].termKey) ? terms[0] : null;
  const stale = latestTerm ? isTermOlderThanYears(latestTerm.termKey, 3) : false;
  const schoolName = school?.name || 'George Mason';
  const openPreview = ({ fileId, offering }) =>
    setPreview({
      fileId,
      title: [course.display, offering.termLabel, offering.section && `Section ${offering.section}`].filter(Boolean).join(' · '),
    });

  return (
    <>
      <Button
        component={RouterLink}
        to={deptPath(deptOf(course.code))}
        startIcon={<ArrowBackIcon />}
        sx={{ mb: { xs: 1, sm: 2 }, ml: -1, minHeight: { xs: 44, sm: 40 } }}
      >
        All {withoutSchool(deptOf(course.code))} courses
      </Button>

      <Box sx={{ mb: { xs: 2, sm: 3 } }}>
        <Typography sx={{ ...eyebrowSx, mb: { xs: 0.5, sm: 1 } }}>
          {school?.name || 'Course'} · {withoutSchool(deptOf(course.code))}
        </Typography>
        <Box aria-hidden sx={{ ...eyebrowAccentSx, mb: { xs: 1, sm: 1.5 } }} />
        <Typography variant="h2" component="h1" sx={{ mb: 0.5 }}>
          {schoolOf(course.code) !== DEFAULT_SCHOOL && `${school?.short || schoolOf(course.code).toUpperCase()} `}
          {course.display}
        </Typography>
        <Typography variant="h4" component="p" color="text.secondary" sx={{ mb: { xs: 1.25, sm: 1.5 } }}>
          {course.title}
        </Typography>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', mb: { xs: 1.25, sm: 1.5 } }}>
          {course.credits && (
            <Chip
              size="small"
              sx={{ bgcolor: 'surface.soft', color: 'primary.main', borderColor: 'transparent' }}
              label={countLabel(course.credits, 'credit')}
            />
          )}
          {latestTerm && <Chip size="small" variant="outlined" label={`Latest: ${latestTerm.label}`} />}
          <ShareButton
            title={`${course.display} – ${schoolName}`}
            text={`${course.display} syllabi at ${schoolName} – findmysyllabus`}
          />
        </Stack>
        {stale && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: { xs: 1.25, sm: 1.5 } }}>
            The newest syllabus on file is from {latestTerm.label}. Took it more recently?{' '}
            <Link component={RouterLink} to={uploadPath(course.code)} sx={{ fontWeight: 500 }}>
              Upload a newer one
            </Link>
            .
          </Typography>
        )}
        <CourseDetails course={course} school={school} summarized={summarized} />
      </Box>

      {summarized && (
        <>
          <CourseRollup display={course.display} record={course.rollup} />
          <CoursePrereqs course={course} school={school} />
        </>
      )}

      <AskCourse key={course.code} code={course.code} display={course.display} offerings={offerings} onPreview={openPreview} />

      <CompareProfessors code={course.code} display={course.display} offerings={offerings} onPreview={openPreview} />

      {offerings.length === 0 ? (
        <Stack spacing={{ xs: 3, sm: 4 }}>
          <NoSyllabusYet course={course} />
          <NearbyCourses code={course.code} />
        </Stack>
      ) : (
        <CourseSyllabi
          code={course.code}
          display={course.display}
          hideBackground={Boolean(course.prereqs)}
          allMasonKorea={offerings.length > 0 && offerings.every((o) => campusOf(o, course.code) === 'Mason Korea')}
          term={term}
          setTerm={setTerm}
          terms={terms}
          instructor={instructor}
          setInstructor={setInstructor}
          instructors={instructors}
          visible={visible}
          onPreview={openPreview}
        />
      )}

      <PdfPreviewDialog
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        fileId={preview?.fileId}
        title={preview?.title}
      />
    </>
  );
}

function CatalogLink({ course, school }) {
  const catalogUrl = catalogCourseUrl(course.code);
  if (!catalogUrl) return null;
  return (
    <Link
      href={catalogUrl}
      target="_blank"
      rel="noopener noreferrer"
      variant="body2"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, whiteSpace: 'nowrap', fontWeight: 500 }}
    >
      Official {school?.short || schoolOf(course.code).toUpperCase()} catalog entry <OpenInNewIcon sx={{ fontSize: 15 }} aria-hidden />
    </Link>
  );
}

// The catalog's prerequisites and the official catalog link, under our summary.
function CoursePrereqs({ course, school }) {
  return (
    <Box sx={{ mb: { xs: 2, sm: 3 }, display: 'grid', gap: 0.75 }}>
      {course.prereqs && (
        <Box>
          <Typography variant="body2" color="text.secondary" sx={{ maxWidth: '68ch' }}>
            <strong>Prerequisites:</strong> <PrereqText text={course.prereqs} school={schoolOf(course.code)} />
          </Typography>
          {GRADE_MARK.test(course.prereqs) && <GradeNote />}
        </Box>
      )}
      <Typography variant="body2">
        <CatalogLink course={course} school={school} />
      </Typography>
    </Box>
  );
}

// A short catalog description, prerequisites and a reference link to the official catalog entry
// when there's no summary of our own.
function CourseDetails({ course, school, summarized }) {
  const catalogLink = <CatalogLink course={course} school={school} />;
  if (summarized) return null;
  if (!course.description && !course.prereqs && !catalogCourseUrl(course.code)) return null;
  return (
    <Box>
      {course.description ? (
        <ShortText text={course.description} sentences={2} after={catalogLink} sx={{ mb: 1, maxWidth: '68ch' }} />
      ) : (
        catalogCourseUrl(course.code) && <Typography sx={{ mb: 1 }}>{catalogLink}</Typography>
      )}
      {course.prereqs && (
        <Box>
          <Typography variant="body2" color="text.secondary">
            <strong>Prerequisites:</strong> <PrereqText text={course.prereqs} school={schoolOf(course.code)} />
          </Typography>
          {GRADE_MARK.test(course.prereqs) && <GradeNote />}
        </Box>
      )}
    </Box>
  );
}

function CourseSyllabi({ code, display, hideBackground, allMasonKorea, term, setTerm, terms, instructor, setInstructor, instructors, visible, onPreview }) {
  const totalVisible = visible.reduce((sum, g) => sum + g.offerings.length, 0);
  const totalAll = terms.reduce((sum, g) => sum + g.offerings.length, 0);
  const filtered = term !== ALL || instructor !== ALL;

  return (
    <>
      <Paper
        variant="outlined"
        sx={{
          px: { xs: 1.5, sm: 2 },
          py: { xs: 1.25, sm: 1.5 },
          mb: { xs: 2, sm: 3 },
          display: 'flex',
          flexDirection: { xs: 'column', sm: 'row' },
          alignItems: { sm: 'center' },
          justifyContent: 'space-between',
          gap: { xs: 1.25, sm: 1.5 },
        }}
      >
        <Stack direction="row" sx={{ alignItems: 'center', columnGap: 2, rowGap: 0.5, flexWrap: 'wrap' }}>
          <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 500 }}>
            {filtered
              ? `Showing ${totalVisible} of ${countLabel(totalAll, 'syllabus', 'syllabi')}`
              : `${countLabel(totalAll, 'syllabus', 'syllabi')} across ${countLabel(terms.length, 'term')}`}
          </Typography>
          <Link
            component={RouterLink}
            to={searchPath(code)}
            variant="body2"
            sx={{ fontWeight: 500, display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
          >
            Search inside these syllabi
          </Link>
          {filtered && (
            <Button
              size="small"
              sx={{ minHeight: { xs: 44, sm: 34 } }}
              onClick={() => {
                setTerm(ALL);
                setInstructor(ALL);
              }}
            >
              Reset
            </Button>
          )}
        </Stack>
        <Stack
          direction="row"
          sx={{
            display: { xs: totalAll <= 3 ? 'none' : 'flex', sm: 'flex' },
            gap: { xs: 1, sm: 1.5 },
            width: { xs: '100%', sm: 'auto' },
          }}
        >
          <TextField
            select
            size="small"
            label="Term"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            sx={{
              flex: { xs: 1, sm: '0 0 auto' },
              minWidth: { xs: 0, sm: 165 },
              '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 'auto' } },
            }}
          >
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
            sx={{
              flex: { xs: 1, sm: '0 0 auto' },
              minWidth: { xs: 0, sm: 200 },
              '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 'auto' } },
            }}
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

      {allMasonKorea && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          All syllabi on file are from Mason Korea; Fairfax sections may differ.
        </Typography>
      )}

      <Stack spacing={{ xs: 2, sm: 3 }}>
        {visible.map((group) => (
          <Box key={group.termKey} component="section">
            <Stack direction="row" sx={{ alignItems: 'center', gap: 1.25, mb: { xs: 0.75, sm: 1.25 } }}>
              <Box aria-hidden sx={goldDotSx} />
              <Typography variant="h6" component="h2">
                {group.label}
              </Typography>
              <Chip size="small" variant="outlined" label={countLabel(group.offerings.length, 'syllabus', 'syllabi')} />
            </Stack>
            <Card sx={{ '&:has(a:hover)': { transform: 'none' } }}>
              {group.offerings.map((o, i) => (
                <Box key={o.id || `${o.fileId}-${o.section}-${i}`}>
                  {i > 0 && <Divider />}
                  <OfferingRow offering={o} courseCode={code} courseDisplay={display} hideBackground={hideBackground} onPreview={onPreview} />
                </Box>
              ))}
            </Card>
          </Box>
        ))}
        {visible.length === 0 && <Alert severity="info">No syllabi match those filters.</Alert>}
      </Stack>

      <Box sx={{ mt: { xs: 2.5, sm: 4 } }}>
        <UploadPrompt code={code} />
      </Box>
    </>
  );
}

// "Across all professors, CS 310 usually covers...": one AI overview made from the
// summaries of the course's syllabi. Only courses with two or more have one.
// It opens with one sentence and the grading bar; everything else sits behind "More details".
function CourseRollup({ display, record }) {
  const [open, setOpen] = useState(false);
  if (!hasRollup(record?.rollup)) return null;
  const { overview, grading } = record.rollup;
  return (
    <Card
      variant="outlined"
      component="section"
      aria-label="Across all syllabi"
      sx={{ mb: { xs: 2, sm: 3 }, bgcolor: 'surface.cardTint' }}
      data-testid="course-rollup"
    >
      <CardContent sx={{ p: { xs: 2, sm: 2.5 }, display: 'grid', gap: { xs: 1, sm: 1.25 }, '&:last-child': { pb: { xs: 2, sm: 2.5 } } }}>
        <Typography
          variant="subtitle1"
          component="p"
          sx={{ fontWeight: 600, fontSize: '1.1rem', display: 'flex', alignItems: 'center', gap: 1 }}
        >
          <SummarizeIcon fontSize="small" color="primary" /> Across all syllabi for {display}
        </Typography>
        {overview && <ShortText text={overview} sentences={1} />}
        {grading?.length > 0 && <GradingMix grading={grading} />}
        <Box>
          <Button
            size="small"
            variant="outlined"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            endIcon={open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            sx={{ minHeight: { xs: 44, sm: 34 } }}
          >
            {open ? 'Fewer details' : 'More details'}
          </Button>
        </Box>
        <Collapse in={open} unmountOnExit>
          <Divider sx={{ my: 1 }} />
          <SyllabusSummary record={record} hideOverview hideBackground hideGradingMix />
        </Collapse>
      </CardContent>
    </Card>
  );
}

// A course with no syllabus: one block with both ways to fill the gap. Requests move the course to
// the front of the daily web search (scraper/syllabus_scraper/search.py select_targets).
function NoSyllabusYet({ course }) {
  return (
    <Box
      component="section"
      aria-labelledby="no-syllabus-heading"
      sx={{
        p: { xs: 2, sm: 3 },
        border: 1,
        borderColor: 'surface.cardBorder',
        borderRadius: `${RADIUS.md}px`,
        bgcolor: 'background.paper',
      }}
    >
      <Typography id="no-syllabus-heading" variant="h6" component="h2" sx={{ mb: 0.5 }}>
        No syllabus yet.
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        Ask for it and we look for it first, or upload yours if you took it.
      </Typography>
      {course.hasOnlineHint && (
        <Typography variant="body2" sx={{ mb: 2, fontWeight: 500 }}>
          A syllabus for this course was spotted online. Took it? Upload it.
        </Typography>
      )}
      <RequestSyllabus key={course.code} code={course.code} display={course.display}>
        <Button
          component={RouterLink}
          to={uploadPath(course.code)}
          variant="outlined"
          sx={{ minHeight: { xs: 44, sm: 40 } }}
        >
          Upload a syllabus
        </Button>
      </RequestSyllabus>
    </Box>
  );
}

// Courses in the same subject that do have syllabi, closest course numbers first, so a page with
// nothing yet still leads somewhere. Shares the subject list's cache with the home page.
function NearbyCourses({ code }) {
  const dept = deptOf(code);
  const { data } = useQuery({ queryKey: ['courses', dept], queryFn: () => api.courses(dept) });
  const number = (c) => parseInt(String(c).replace(/^.*?(\d+).*$/, '$1'), 10) || 0;
  const near = (data?.courses || [])
    .filter((c) => c.hasSyllabi && c.code !== code)
    .sort((a, b) => Math.abs(number(a.code) - number(code)) - Math.abs(number(b.code) - number(code)))
    .slice(0, 3)
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
  if (near.length === 0) return null;
  return (
    <StartList
      id="nearby-courses-heading"
      title={`Other ${withoutSchool(dept)} courses with syllabi`}
      items={near.map((c) => ({ key: c.code, to: `/courses/${c.code}`, name: displayCourse(c.code), detail: c.title }))}
    />
  );
}

const searchPath = (code) =>
  `/search?${new URLSearchParams({
    ...(schoolOf(code) !== DEFAULT_SCHOOL && { school: schoolOf(code) }),
    course: code,
  })}`;

const uploadPath = (code) =>
  `/upload?${new URLSearchParams({
    course: displayCourse(code),
    ...(schoolOf(code) !== DEFAULT_SCHOOL && { school: schoolOf(code) }),
  })}`;

function UploadPrompt({ code }) {
  return (
    <Alert
      severity="success"
      variant="outlined"
      action={
        <Button component={RouterLink} to={uploadPath(code)} color="inherit" sx={{ minHeight: { xs: 44, sm: 40 } }}>
          Upload
        </Button>
      }
    >
      Have a syllabus for this course that’s missing here? Share it.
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
