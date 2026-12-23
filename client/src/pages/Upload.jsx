import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, CircularProgress, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { api } from '../api';
import { compareTermKeys, currentTerm, parseUploadTerm, recentTerms } from '../lib/terms';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { usePageMeta } from '../lib/seo';
import { CourseField, ProfessorField } from '../components/CourseFields';
import { StartList } from '../components/PopularSubjects';
import { SchoolPicker, useSchool } from '../components/School';
import { RADIUS, eyebrowAccentSx, eyebrowSx } from '../theme';

const MAX_BYTES = 4 * 1024 * 1024;
// Some professors post the syllabus as a web page; the site makes a PDF copy of those.
const isHtml = (file) => file.type === 'text/html' || /\.html?$/i.test(file.name);
const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const emptyForm = (course, defaultTerm) => ({ course, term: defaultTerm, section: '', instructor: '' });
const untouched = () => ({ course: false, term: false, section: false, instructor: false });

function listWords(items) {
  if (items.length <= 1) return items[0] || '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

export default function Upload() {
  const [params, setParams] = useSearchParams();
  const { school, schools, chosen } = useSchool();
  const ready = Boolean(chosen && school);
  const baseTerms = useMemo(() => recentTerms(), []);
  const defaultTerm = useMemo(() => currentTerm().label, []);
  usePageMeta(
    ready
      ? {
          title: `Upload a syllabus · ${school.name}`,
          description: `Share a PDF or HTML course syllabus for ${school.name}. No account needed.`,
          canonical: school.key === DEFAULT_SCHOOL ? '/upload' : `/upload?school=${school.key}`,
        }
      : {
          title: 'Upload a syllabus',
          description: 'Share a PDF or HTML course syllabus for your school. No account needed.',
          canonical: '/upload',
        }
  );
  const initialCourse = params.get('course') || '';
  const [seenCourse, setSeenCourse] = useState(initialCourse);
  const [form, setForm] = useState(() => emptyForm(initialCourse, defaultTerm));
  const [detectedTerm, setDetectedTerm] = useState(null);
  const termOptions = useMemo(() => {
    const extra = [detectedTerm, parseUploadTerm(form.term)].filter(
      (t) => t && !baseTerms.some((b) => b.key === t.key)
    );
    if (extra.length === 0) return baseTerms;
    const unique = [...new Map(extra.map((t) => [t.key, t])).values()];
    return [...baseTerms, ...unique].sort((a, b) => compareTermKeys(a.key, b.key));
  }, [baseTerms, detectedTerm, form.term]);
  if (initialCourse !== seenCourse) {
    setSeenCourse(initialCourse);
    if (initialCourse) {
      setForm((prev) => ({ ...prev, course: initialCourse }));
    }
  }
  const { data: requestedData } = useQuery({
    queryKey: ['requested-courses', school?.key],
    queryFn: () => api.requestedCourses(school.key),
    enabled: ready,
    staleTime: 5 * 60 * 1000,
  });
  const requested = requestedData?.requests || [];
  const [file, setFile] = useState(null);
  const [fileError, setFileError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [detectNotice, setDetectNotice] = useState(null); // { kind: 'prefilled' | 'partial' | 'fallback' | 'rate-limited', text?: string } | null
  const inputRef = useRef(null);
  const latestPickRef = useRef(0);
  const touchedRef = useRef(untouched());

  const upload = useMutation({ mutationFn: api.upload });
  const detect = useMutation({
    mutationFn: api.detectUpload,
  });

  function updateField(key, value) {
    setForm((prev) => {
      if (prev[key] === value) return prev;
      touchedRef.current[key] = true;
      return { ...prev, [key]: value };
    });
  }
  const set = (key) => (e) => updateField(key, e.target.value);

  async function handleFile(picked) {
    const pickId = ++latestPickRef.current;
    setFileError('');
    setDetectNotice(null);
    if (!picked) {
      setFile(null);
      return;
    }
    const refused = !isPdf(picked) && !isHtml(picked) ? 'Choose a PDF or HTML file.' : picked.size > MAX_BYTES ? 'File must be under 4 MB.' : '';
    // A refused file also drops the one picked before it, so that one can't be sent by mistake.
    setFile(refused ? null : picked);
    if (refused) {
      // What was filled in from the file before it goes too; what the student typed stays.
      setDetectedTerm(null);
      const empty = emptyForm(initialCourse, defaultTerm);
      setForm((prev) => Object.fromEntries(Object.keys(empty).map((key) => [key, touchedRef.current[key] ? prev[key] : empty[key]])));
      return setFileError(refused);
    }

    try {
      const detected = await detect.mutateAsync({
        file: picked,
        school: ready ? school.key : DEFAULT_SCHOOL,
        course: initialCourse || form.course,
      });
      if (pickId !== latestPickRef.current) return;

      const termMatch = parseUploadTerm(detected?.term);
      setDetectedTerm(termMatch);
      const canFill = (key, prevVal) => !touchedRef.current[key] || !String(prevVal || '').trim();
      setForm((prev) => ({
        course: detected?.course && canFill('course', prev.course) ? detected.course : prev.course,
        term: termMatch
          ? canFill('term', prev.term)
            ? termMatch.label
            : prev.term
          : touchedRef.current.term
            ? prev.term
            : defaultTerm,
        section: detected?.section && canFill('section', prev.section) ? detected.section : prev.section,
        instructor: detected?.instructor && canFill('instructor', prev.instructor) ? detected.instructor : prev.instructor,
      }));
      const filledOther = [
        detected?.course && !touchedRef.current.course && 'course',
        detected?.section && !touchedRef.current.section && 'section',
        detected?.instructor && !touchedRef.current.instructor && 'professor',
      ].filter(Boolean);
      const hasAny = Boolean(detected?.course || termMatch || detected?.section || detected?.instructor);
      if (!hasAny) {
        setDetectNotice({ kind: 'fallback' });
      } else if (termMatch) {
        setDetectNotice({ kind: 'prefilled' });
      } else if (filledOther.length > 0) {
        const suffix = touchedRef.current.term ? '.' : ' and choose the term.';
        setDetectNotice({
          kind: 'partial',
          text: `We filled in the ${listWords(filledOther)} from your file — check ${filledOther.length === 1 ? 'it' : 'them'}${suffix}`,
        });
      } else {
        setDetectNotice({ kind: 'fallback' });
      }
    } catch (err) {
      if (pickId !== latestPickRef.current) return;
      if (err?.status === 413 || err?.status === 415 || err?.status === 422) {
        setFile(null);
        setDetectedTerm(null);
        setFileError(err.message);
        return;
      }
      setDetectNotice({ kind: err?.status === 429 ? 'rate-limited' : 'fallback' });
    }
  }

  function pickFile(e) {
    const picked = e.target.files?.[0] || null;
    e.target.value = '';
    handleFile(picked);
  }

  function onDrop(e) {
    e.preventDefault();
    setDragging(false);
    handleFile(e.dataTransfer?.files?.[0] || null);
  }

  function submit(e) {
    e.preventDefault();
    if (!ready) return;
    if (!file) return setFileError('Choose a PDF or HTML file.');
    upload.mutate({ ...form, file, school: school.key });
  }

  function startOver() {
    latestPickRef.current += 1; // details still being read from the old file are for the old form
    setFile(null);
    setFileError('');
    setDetectNotice(null);
    setDetectedTerm(null);
    setForm(emptyForm(initialCourse, defaultTerm));
    touchedRef.current = untouched();
    detect.reset();
    upload.reset();
  }

  if (upload.isSuccess) return <UploadDone onAgain={startOver} />;

  return (
    <Box sx={{ maxWidth: 680, mx: 'auto' }}>
      <Box sx={{ mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>
          {ready ? `${school.name} · student contribution` : 'Student contribution'}
        </Typography>
        <Box aria-hidden sx={eyebrowAccentSx} />
        <Typography variant="h2" component="h1" sx={{ mb: 1 }}>
          Upload a syllabus
        </Typography>
        <Typography color="text.secondary">
          Drop your file first and we&apos;ll fill in the details for you to check. No account needed.
          {ready && schools.length > 1 && ` This one is for ${school.name}; pick another school at the top.`}
        </Typography>
      </Box>

      <Paper
        variant="outlined"
        component="form"
        onSubmit={submit}
        sx={{ p: { xs: 2.5, sm: 4 } }}
      >
        <Stack spacing={2.5}>
          {!ready && (
            <SchoolPicker
              label="Your school"
              required
              onPick={(next) => {
                const nextParams = new URLSearchParams(params);
                if (next && next !== DEFAULT_SCHOOL) nextParams.set('school', next);
                else nextParams.delete('school');
                setParams(nextParams, { replace: true });
              }}
            />
          )}

          <Box
            role="button"
            tabIndex={0}
            aria-label={file ? `Selected file ${file.name}. Choose a different PDF or HTML file` : 'Drop a PDF or HTML syllabus here, or press Enter to choose a file'}
            onClick={() => inputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                inputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            sx={{
              border: '2px dashed',
              borderColor: dragging || file ? 'primary.main' : 'surface.lineStrong',
              bgcolor: dragging ? 'surface.soft' : 'surface.subtle',
              borderRadius: `${RADIUS.md}px`,
              p: { xs: 2.5, sm: 3.5 },
              textAlign: 'center',
              cursor: 'pointer',
              transition: 'border-color 150ms, background-color 150ms',
              '&:hover': { borderColor: 'primary.main', bgcolor: 'surface.soft' },
              '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
            }}
          >
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf,text/html,.html,.htm"
              hidden
              onChange={pickFile}
              data-testid="syllabus-file-input"
            />
            <Stack spacing={1} sx={{ alignItems: 'center' }}>
              <UploadFileIcon color="primary" fontSize="large" />
              <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                {file ? file.name : 'Drop your syllabus here, or choose a file'}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                PDF or HTML, max 4 MB
              </Typography>
              {detect.isPending && (
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', pt: 0.5 }}>
                  <CircularProgress size={16} />
                  <Typography variant="body2" color="text.secondary">
                    Reading your syllabus…
                  </Typography>
                </Stack>
              )}
            </Stack>
          </Box>

          {fileError && <Alert severity="warning">{fileError}</Alert>}
          {detectNotice?.kind === 'prefilled' && (
            <Alert severity="success" variant="outlined">
              We filled these in from your file — check them
            </Alert>
          )}
          {detectNotice?.kind === 'partial' && (
            <Alert severity="info" variant="outlined">
              {detectNotice.text}
            </Alert>
          )}
          {detectNotice?.kind === 'fallback' && (
            <Alert severity="info" variant="outlined">
              We couldn&apos;t read the details automatically — please fill them in below.
            </Alert>
          )}
          {detectNotice?.kind === 'rate-limited' && (
            <Alert severity="info" variant="outlined">
              Too many files checked — fill in the details yourself
            </Alert>
          )}

          <CourseField
            school={ready ? school.key : null}
            value={form.course}
            onChange={(course) => updateField('course', course)}
            required
          />
          <TextField select label="Term" value={form.term} onChange={set('term')} required>
            {termOptions.map((t) => (
              <MenuItem key={t.key} value={t.label}>
                {t.label}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            label="Section (optional)"
            placeholder="001"
            value={form.section}
            onChange={set('section')}
            helperText="Leave blank if you don't know it"
          />
          <ProfessorField
            school={ready ? school.key : null}
            course={form.course}
            value={form.instructor}
            onChange={(instructor) => updateField('instructor', instructor)}
            label="Professor (optional)"
            helperText="Last name, first name. Leave blank if you don't know it"
          />
          {upload.isError && <Alert severity="error">{upload.error.message}</Alert>}
          <Button type="submit" variant="contained" size="large" loading={upload.isPending}>
            Submit for review
          </Button>
        </Stack>
      </Paper>

      {ready && requested.length > 0 && (
        <Box sx={{ mt: { xs: 3, sm: 4 } }}>
          <StartList
            id="upload-requested-heading"
            title="Most requested syllabi"
            items={requested.map((c) => ({
              key: c.code,
              to: `/upload?${new URLSearchParams({
                course: c.display,
                ...(school.key !== DEFAULT_SCHOOL && { school: school.key }),
              })}`,
              name: c.display,
              detail: c.title || 'Missing syllabus',
              accent: countLabel(c.count, 'request'),
            }))}
          />
        </Box>
      )}
    </Box>
  );
}

function UploadDone({ onAgain }) {
  // "Upload a syllabus" in the header links to this same page, so opening it again means another upload.
  const { key } = useLocation();
  const [firstKey] = useState(key);
  useEffect(() => {
    if (key !== firstKey) onAgain();
  }, [key, firstKey, onAgain]);
  return (
    <Stack spacing={2} sx={{ maxWidth: 680, mx: 'auto', alignItems: 'flex-start' }}>
      <Alert severity="success" sx={{ width: '100%' }}>
        Thanks! Your syllabus is waiting for review and will show up once it&apos;s approved.
      </Alert>
      <Button variant="outlined" onClick={onAgain} sx={{ minHeight: 44 }}>
        Upload another syllabus
      </Button>
    </Stack>
  );
}
