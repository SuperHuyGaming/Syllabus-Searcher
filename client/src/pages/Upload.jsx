import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Alert, Box, Button, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { api } from '../api';
import { recentTerms } from '../lib/terms';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { usePageMeta } from '../lib/seo';
import { CourseField, ProfessorField } from '../components/CourseFields';
import { SchoolPicker, useSchool } from '../components/School';
import { eyebrowAccentSx, eyebrowSx } from '../theme';

const MAX_BYTES = 4 * 1024 * 1024;
// Some professors post the syllabus as a web page; the site makes a PDF copy of those.
const isHtml = (file) => file.type === 'text/html' || /\.html?$/i.test(file.name);
const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const TERMS = recentTerms();

export default function Upload() {
  const [params, setParams] = useSearchParams();
  const { school, schools, chosen } = useSchool();
  const ready = Boolean(chosen && school);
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
  const [form, setForm] = useState({
    course: params.get('course') || '',
    term: TERMS[0].label,
    section: '',
    instructor: '',
  });
  const [file, setFile] = useState(null);
  const [fileError, setFileError] = useState('');
  const upload = useMutation({ mutationFn: api.upload });

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  function pickFile(e) {
    const picked = e.target.files?.[0] || null;
    setFileError('');
    if (picked && !isPdf(picked) && !isHtml(picked)) return setFileError('Choose a PDF or HTML file.');
    if (picked && picked.size > MAX_BYTES) return setFileError('File must be under 4 MB.');
    setFile(picked);
  }

  function submit(e) {
    e.preventDefault();
    if (!ready) return;
    if (!file) return setFileError('Choose a PDF or HTML file.');
    upload.mutate({ ...form, file, school: school.key });
  }

  if (upload.isSuccess) {
    return (
      <Box sx={{ maxWidth: 680, mx: 'auto' }}>
        <Alert severity="success">
          Thanks! Your syllabus is waiting for review and will show up once it&apos;s approved.
        </Alert>
      </Box>
    );
  }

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
          No account needed. Uploads are checked before they appear on the site.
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
          <CourseField
            school={ready ? school.key : null}
            value={form.course}
            onChange={(course) => setForm((f) => ({ ...f, course }))}
            required
          />
          <TextField select label="Term" value={form.term} onChange={set('term')} required>
            {TERMS.map((t) => (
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
            onChange={(instructor) => setForm((f) => ({ ...f, instructor }))}
            label="Professor (optional)"
            helperText="Last name, first name. Leave blank if you don't know it"
          />
          <Button
            component="label"
            variant="outlined"
            startIcon={<UploadFileIcon />}
            sx={{ justifyContent: 'flex-start', borderStyle: 'dashed', py: 1.5 }}
          >
            {file ? file.name : 'Choose PDF or HTML file (max 4 MB)'}
            <input type="file" accept="application/pdf,.pdf,text/html,.html,.htm" hidden onChange={pickFile} />
          </Button>
          {fileError && <Alert severity="warning">{fileError}</Alert>}
          {upload.isError && <Alert severity="error">{upload.error.message}</Alert>}
          <Button type="submit" variant="contained" size="large" loading={upload.isPending}>
            Submit for review
          </Button>
        </Stack>
      </Paper>
    </Box>
  );
}
