import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Autocomplete,
  Button,
  Card,
  CardActions,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  MenuItem,
  Paper,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { api, syllabusUrl } from '../api';
import { supabase } from '../supabase';
import { compareTermKeys, groupByTerm, recentTerms, termLabel } from '../lib/terms';
import { DEFAULT_SCHOOL, displayCourse, schoolOf } from '../lib/courses';
import { useSchool } from '../components/School';
import { countLabel, pluralize } from '../lib/plural';
import { likelySpellings } from '../lib/professors';
import { fileCheckMessage, virusScanMessage } from '../lib/filecheck';
import { aiCheckMessage } from '../lib/aicheck';
import { scrapeRunMessage, updatedLabel } from '../lib/status';
import { POLICIES, formToSummary, hasSummary, summaryCredit, summaryToForm } from '../lib/summary';
import { CourseField, ProfessorField, useCourseLookup } from '../components/CourseFields';
import CoverageTab from '../components/CoverageTab';
import AnalyticsTab from '../components/AnalyticsTab';
import FeedbackTab from '../components/FeedbackTab';
import { trackAdminSignin } from '../lib/analytics';
import ErrorBoundary from '../components/ErrorBoundary';

// Admins may need to fix syllabi older than the upload form's Fall 2022 cutoff.
const ADMIN_TERMS = recentTerms(new Date(), '2015-1');
// pdf.js is large, so it's only downloaded when an admin opens a PDF.
const PdfViewer = lazy(() => import('../components/PdfViewer'));

export default function Admin() {
  const queryClient = useQueryClient();
  const [session, setSession] = useState(null);

  useEffect(() => {
    if (!supabase) return undefined;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, []);

  // Everything loaded here is kept under the signed-in person ("scope" in the query keys) and
  // forgotten when they sign out, so the next person never sees it.
  const scope = session && (session.user.id || session.user.email);
  useEffect(() => {
    if (!scope) return undefined;
    return () => queryClient.removeQueries({ predicate: (query) => query.queryKey[1] === scope });
  }, [queryClient, scope]);

  if (!supabase) return <Alert severity="warning">Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to use the admin page.</Alert>;
  if (!session) return <SignIn />;
  return <Dashboard key={scope} token={session.access_token} email={session.user.email} scope={scope} />;
}

// Email + password signs in right here. The emailed link is a fallback for a forgotten password.
function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const signIn = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
    },
    onSuccess: () => trackAdminSignin(),
  });
  const sendLink = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: `${window.location.origin}/admin`, shouldCreateUser: false },
      });
      if (error) throw error;
    },
  });
  const failure = signIn.error || sendLink.error;

  return (
    <Paper
      variant="outlined"
      component="form"
      sx={{ p: 4, maxWidth: 420, mx: 'auto' }}
      onSubmit={(e) => {
        e.preventDefault();
        signIn.mutate();
      }}
    >
      <Typography variant="h4" component="h1" sx={{ mb: 2 }}>
        Admin sign-in
      </Typography>
      <Stack spacing={2}>
        <TextField
          type="email"
          label="Email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <TextField
          type="password"
          label="Password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        {failure && <Alert severity="error">{failure.message}</Alert>}
        {sendLink.isSuccess && <Alert severity="success">Check your email for a sign-in link.</Alert>}
        <Button type="submit" variant="contained" loading={signIn.isPending}>
          Sign in
        </Button>
        <Button
          size="small"
          disabled={!email}
          loading={sendLink.isPending}
          onClick={() => sendLink.mutate()}
        >
          Forgot password? Email me a sign-in link
        </Button>
      </Stack>
    </Paper>
  );
}

function Dashboard({ token, email, scope }) {
  const [tab, setTab] = useState('pending');
  const { data } = useQuery({ queryKey: ['pending', scope], queryFn: () => api.pendingUploads(token) });
  const count = data?.uploads?.length;

  return (
    <>
      <Stack
        direction="row"
        sx={{ alignItems: 'center', mb: 1.5 }}
      >
        <Typography variant="h4" component="h1" sx={{ flexGrow: 1 }}>
          Admin
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mr: 1 }}>
          {email}
        </Typography>
        <Button onClick={() => supabase.auth.signOut()}>Sign out</Button>
      </Stack>
      <Tabs value={tab} onChange={(_, next) => setTab(next)} variant="scrollable" scrollButtons="auto" sx={{ mb: 3, borderBottom: 1, borderColor: 'divider' }}>
        <Tab value="pending" label={count ? `Pending uploads (${count})` : 'Pending uploads'} />
        <Tab value="published" label="Published syllabi" />
        <Tab value="professors" label="Professors" />
        <Tab value="coverage" label="Coverage" />
        <Tab value="feedback" label="Reports & requests" />
        <Tab value="analytics" label="Analytics" />
        <Tab value="data" label="Site data" />
      </Tabs>
      {tab === 'pending' && <ReviewQueue token={token} scope={scope} />}
      {tab === 'published' && <Published token={token} scope={scope} />}
      {tab === 'professors' && <Professors token={token} scope={scope} />}
      {tab === 'coverage' && <CoverageTab token={token} scope={scope} />}
      {tab === 'feedback' && <FeedbackTab token={token} scope={scope} />}
      {tab === 'analytics' && <AnalyticsTab token={token} scope={scope} />}
      {tab === 'data' && <SiteData token={token} scope={scope} />}
    </>
  );
}

export function passedAllChecks(upload) {
  const d = upload?.detected;
  return (
    d?.fileCheck?.status === 'clean' &&
    !d?.ai?.unavailable &&
    d?.ai?.verdict === 'legit' &&
    d?.virusScan?.status === 'clean'
  );
}

function ReviewQueue({ token, scope }) {
  const queryClient = useQueryClient();
  const { data, isPending, error } = useQuery({ queryKey: ['pending', scope], queryFn: () => api.pendingUploads(token) });
  const uploads = useMemo(() => data?.uploads || [], [data]);
  const readyUploads = useMemo(() => uploads.filter(passedAllChecks), [uploads]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const [confirmBulkOpen, setConfirmBulkOpen] = useState(false);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [bulkError, setBulkError] = useState(null);
  const cardEls = useRef({});
  const cardActions = useRef({});

  const activeIndex = uploads.length === 0 ? -1 : Math.min(selectedIndex, uploads.length - 1);

  // Approving answers right away; the AI summary is asked for afterwards and reported here.
  const [summaryNote, setSummaryNote] = useState(null);
  const summarizeApproved = (approved) => {
    const what = approved.course_code || 'the syllabus';
    setSummaryNote({ severity: 'info', text: `Approved ${what}. Writing its summary…` });
    api
      .regenerateSummary(approved.file_id, token, approved.course_code)
      .then(() => setSummaryNote({ severity: 'success', text: `Approved ${what}. Summary saved.` }))
      .catch((err) =>
        setSummaryNote({
          severity: 'warning',
          text: `Approved ${what}, but the summary failed (${err.message}). Regenerate it from Published syllabi, or the weekly job will.`,
        })
      );
  };

  useEffect(() => {
    function onKeyDown(e) {
      // Approving publishes the upload, so it takes two keys: one stray keypress can't do it.
      const approveKeys = e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey;
      if ((e.ctrlKey || e.metaKey || e.altKey) && !approveKeys) return;
      const target = e.target;
      if (target && target.closest?.('input, textarea, select, [contenteditable="true"], [role="combobox"], [role="listbox"]')) {
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setHelpOpen((open) => !open);
        return;
      }
      if (helpOpen || confirmBulkOpen || document.querySelector('[role="dialog"]')) return;
      if (uploads.length === 0) return;

      const key = e.key.toLowerCase();
      if (key === 'j') {
        e.preventDefault();
        const next = Math.min(uploads.length - 1, activeIndex + 1);
        setSelectedIndex(next);
        cardEls.current[uploads[next]?.id]?.scrollIntoView?.({ block: 'nearest' });
      } else if (key === 'k') {
        e.preventDefault();
        const prev = Math.max(0, activeIndex - 1);
        setSelectedIndex(prev);
        cardEls.current[uploads[prev]?.id]?.scrollIntoView?.({ block: 'nearest' });
      } else if (approveKeys) {
        e.preventDefault(); // Enter would also press the focused button
        const current = uploads[activeIndex];
        const act = current && cardActions.current[current.id];
        if (act?.canApprove && !e.repeat) act.approve();
      }
      // No single-key reject: one stray keypress could reject an upload for good.
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uploads, activeIndex, helpOpen, confirmBulkOpen]);

  async function approveAllPassed() {
    setBulkApproving(true);
    setBulkError(null);
    let approvedCount = 0;
    try {
      for (const u of readyUploads) {
        const approved = await api.approve(
          u.id,
          {
            course: displayCourse(u.course_code),
            term: u.term_key,
            section: u.section,
            instructor: u.instructor,
            title: '',
          },
          token
        );
        approvedCount += 1;
        if (approved?.file_id) summarizeApproved(approved);
      }
      setConfirmBulkOpen(false);
    } catch (err) {
      setBulkError(`Approved ${approvedCount} of ${readyUploads.length} before an error: ${err.message}`);
    } finally {
      setBulkApproving(false);
      queryClient.invalidateQueries({ queryKey: ['pending'] });
      queryClient.invalidateQueries({ queryKey: ['course'] });
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    }
  }

  return (
    <>
      {error && <Alert severity="error">{error.message}</Alert>}
      {bulkError && (
        <Alert severity="error" onClose={() => setBulkError(null)} sx={{ mb: 2 }}>
          {bulkError}
        </Alert>
      )}
      {summaryNote && (
        <Alert severity={summaryNote.severity} onClose={() => setSummaryNote(null)} sx={{ mb: 2 }} role="status">
          {summaryNote.text}
        </Alert>
      )}
      {!isPending && !error && uploads.length === 0 && <Alert severity="info">Nothing to review.</Alert>}
      {uploads.length > 0 && (
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 2 }}>
          <Button
            variant="outlined"
            size="small"
            disabled={readyUploads.length === 0 || bulkApproving}
            onClick={() => setConfirmBulkOpen(true)}
            sx={{ minHeight: { xs: 44, sm: 36 } }}
          >
            {readyUploads.length > 0
              ? `Approve all that passed checks (${readyUploads.length})`
              : 'Approve all that passed checks'}
          </Button>
          <Button size="small" onClick={() => setHelpOpen(true)} sx={{ minHeight: { xs: 44, sm: 36 } }}>
            Shortcuts (?)
          </Button>
        </Stack>
      )}
      <Stack spacing={2}>
        {uploads.map((upload, idx) => (
          <UploadCard
            key={upload.id}
            upload={upload}
            token={token}
            selected={idx === activeIndex}
            onSelect={() => setSelectedIndex(idx)}
            cardRef={(el) => {
              if (el) cardEls.current[upload.id] = el;
              else delete cardEls.current[upload.id];
            }}
            onActions={(id, actions) => {
              if (actions) cardActions.current[id] = actions;
              else delete cardActions.current[id];
            }}
            onApproved={summarizeApproved}
          />
        ))}
      </Stack>

      <Dialog open={confirmBulkOpen} onClose={() => !bulkApproving && setConfirmBulkOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Approve {countLabel(readyUploads.length, 'upload')}?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            {readyUploads.length} pending {readyUploads.length === 1 ? 'upload' : 'uploads'} passed both the file check
            and the AI check ({readyUploads.map((u) => displayCourse(u.course_code)).join(', ')}). Approving will
            publish {readyUploads.length === 1 ? 'it' : 'them'} to the site.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmBulkOpen(false)} disabled={bulkApproving}>
            Cancel
          </Button>
          <Button variant="contained" onClick={approveAllPassed} loading={bulkApproving}>
            Approve {readyUploads.length}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={helpOpen} onClose={() => setHelpOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Keyboard shortcuts</DialogTitle>
        <DialogContent>
          <Stack spacing={1} sx={{ pt: 0.5 }}>
            {[
              ['J', 'Next pending upload'],
              ['K', 'Previous pending upload'],
              ['Ctrl+Enter', 'Approve selected upload'],
              ['?', 'Show or hide this help'],
            ].map(([key, desc]) => (
              <Stack key={key} direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
                <Typography variant="body2">{desc}</Typography>
                <Chip size="small" variant="outlined" label={key} />
              </Stack>
            ))}
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
            Shortcuts are ignored while typing in an input field.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHelpOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

// Lists the term picker's options, keeping an older term the record already has.
function termOptions(current) {
  if (!current || ADMIN_TERMS.some((t) => t.key === current)) return ADMIN_TERMS;
  return [...ADMIN_TERMS, { key: current, label: termLabel(current) }].sort((a, b) => compareTermKeys(a.key, b.key));
}

// Course, term, section and professor inputs, shared by the review and edit forms.
// A course that isn't on the site yet also needs a title.
// `school` is the school of the syllabus being edited; a bare code is read there.
function DetailFields({ form, setForm, school, professorsField = 'instructor' }) {
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));
  const { code, known, loaded } = useCourseLookup(form.course, school);
  const isNew = Boolean(code && loaded && !known);

  return (
    <Stack spacing={2} sx={{ mt: 2 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <CourseField size="small" school={school} value={form.course} onChange={set('course')} />
        <TextField
          select
          size="small"
          label="Term"
          value={form.term}
          onChange={(e) => set('term')(e.target.value)}
          sx={{ minWidth: 160 }}
        >
          {termOptions(form.term).map((t) => (
            <MenuItem key={t.key} value={t.key}>
              {t.label}
            </MenuItem>
          ))}
        </TextField>
        <TextField size="small" label="Section" value={form.section} onChange={(e) => set('section')(e.target.value)} />
      </Stack>
      <ProfessorField
        size="small"
        label="Professors"
        school={school}
        course={form.course}
        value={form[professorsField]}
        onChange={set(professorsField)}
        helperText='Separate several professors with ";" (e.g. "Zhu, Z; Yu, F")'
      />
      {isNew && (
        <TextField
          size="small"
          label={`Course title for ${displayCourse(code)}`}
          value={form.title}
          onChange={(e) => set('title')(e.target.value)}
          helperText="This course isn't on the site yet, so it needs a title."
        />
      )}
    </Stack>
  );
}

function UploadCard({ upload, token, selected, onSelect, cardRef, onActions, onApproved }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    course: displayCourse(upload.course_code),
    term: upload.term_key,
    section: upload.section,
    instructor: upload.instructor,
    title: '',
  });
  const [note, setNote] = useState('');
  const [htmlPreview, setHtmlPreview] = useState(null);
  const [pdfData, setPdfData] = useState(null);
  const [openError, setOpenError] = useState(null);
  const [opening, setOpening] = useState(false);
  const done = () => {
    queryClient.invalidateQueries({ queryKey: ['pending'] });
    queryClient.invalidateQueries({ queryKey: ['course'] });
    queryClient.invalidateQueries({ queryKey: ['courses'] });
  };
  const approve = useMutation({
    mutationFn: () => api.approve(upload.id, form, token),
    onSuccess: (approved) => {
      done();
      if (approved?.file_id) onApproved?.(approved);
    },
  });
  const reject = useMutation({ mutationFn: () => api.reject(upload.id, note, token), onSuccess: done });
  // Checks the details as typed on the card, so a fix can be confirmed before approving.
  const aiCheck = useMutation({
    mutationFn: () => api.aiCheck(upload.id, form, token),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['pending'] }),
  });
  const failure = approve.error || reject.error;

  // The file needs the admin token, so fetch it rather than linking to it. Both kinds
  // are shown on this page: a PDF is drawn by pdf.js (see PdfViewer), and an HTML page,
  // which would run on this site with the admin signed in if opened as a blob, goes in
  // a sandboxed frame (no scripts, no access to this page).
  async function openFile() {
    setOpenError(null);
    setOpening(true);
    try {
      const blob = await api.pendingFile(upload.id, token);
      if (blob.type.startsWith('text/html')) setHtmlPreview(await blob.text());
      else setPdfData(await blob.arrayBuffer());
    } catch (err) {
      setOpenError(err.message);
    } finally {
      setOpening(false);
    }
  }

  // Opens a PDF in the browser's own viewer, for Ctrl+F and printing. Stored PDFs are
  // rebuilt without scripts, so this is safe enough; HTML never opens this way (it
  // would run on this site). The tab is opened during the click, before the download,
  // or the browser's popup blocker would stop it.
  async function openInTab() {
    setOpenError(null);
    const tab = window.open('', '_blank');
    if (!tab) {
      setOpenError('The browser blocked the new tab. Allow pop-ups for this site and try again.');
      return;
    }
    tab.opener = null;
    try {
      const blob = await api.pendingFile(upload.id, token);
      if (!blob.type.startsWith('application/pdf')) throw new Error('Only PDFs open in a new tab. Use View file for web pages.');
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
      tab.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      tab.close();
      setOpenError(err.message);
    }
  }

  const detected = upload.detected;
  const fileCheck = fileCheckMessage(detected?.fileCheck);
  const virusScan = virusScanMessage(detected?.virusScan);
  const infected = detected?.virusScan?.status === 'infected';

  useEffect(() => {
    if (!onActions) return undefined;
    onActions(upload.id, {
      approve: () => approve.mutate(),
      reject: () => reject.mutate(),
      canApprove: !infected && !approve.isPending,
      canReject: !reject.isPending,
    });
    return () => onActions(upload.id, null);
  });

  return (
    <Card
      ref={cardRef}
      variant="outlined"
      data-selected={selected ? 'true' : 'false'}
      onClick={onSelect}
      sx={selected ? { borderColor: 'primary.main', boxShadow: (t) => `0 0 0 1px ${t.palette.primary.main}` } : undefined}
    >
      <CardContent>
        <Typography sx={{ fontWeight: 500 }}>
          Student entered: {schoolOf(upload.course_code) !== DEFAULT_SCHOOL && `${schoolOf(upload.course_code).toUpperCase()} `}
          {displayCourse(upload.course_code)} · {termLabel(upload.term_key)} · Section {upload.section} ·{' '}
          {upload.instructor}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          Uploaded {new Date(upload.created_at).toLocaleString()} · {(upload.file_size / 1024).toFixed(0)} KB
        </Typography>

        {fileCheck && (
          <Alert severity={fileCheck.severity} sx={{ mt: 1 }}>
            {fileCheck.text}
          </Alert>
        )}
        {virusScan && (
          <Alert severity={virusScan.severity} sx={{ mt: 1 }}>
            {virusScan.text}
          </Alert>
        )}

        {detected?.courseCodes && (
          <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: 'wrap', gap: 1 }}>
            <Typography variant="body2">Azure found:</Typography>
            {[...detected.courseCodes, ...detected.terms].map((value) => (
              <Chip key={value} size="small" label={value} />
            ))}
          </Stack>
        )}

        <AiCheck ai={detected?.ai} running={aiCheck.isPending} error={aiCheck.error} onRun={() => aiCheck.mutate()} />

        <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
          View the file and fix anything that doesn&apos;t match before approving.
        </Typography>
        <DetailFields form={form} setForm={setForm} school={schoolOf(upload.course_code)} />
        <TextField
          size="small"
          label="Reject reason (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          fullWidth
          sx={{ mt: 2 }}
        />
        {(failure || openError) && (
          <Alert severity="error" sx={{ mt: 1 }}>
            {failure?.message || openError}
          </Alert>
        )}
      </CardContent>
      <CardActions>
        <Button onClick={openFile} loading={opening}>
          View file
        </Button>
        {detected?.fileCheck?.status !== 'html' && <Button onClick={openInTab}>Open in new tab</Button>}
        <Button variant="contained" onClick={() => approve.mutate()} loading={approve.isPending} disabled={infected}>
          Approve
        </Button>
        <Button color="error" onClick={() => reject.mutate()} loading={reject.isPending}>
          Reject
        </Button>
      </CardActions>
      <Dialog open={htmlPreview !== null} onClose={() => setHtmlPreview(null)} fullWidth maxWidth="lg">
        <DialogTitle>HTML syllabus preview (scripts off)</DialogTitle>
        <DialogContent dividers sx={{ p: 0 }}>
          <iframe
            title="Uploaded syllabus"
            sandbox=""
            srcDoc={htmlPreview || ''}
            style={{ width: '100%', height: '70vh', border: 0, background: '#fff' }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHtmlPreview(null)}>Close</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={pdfData !== null} onClose={() => setPdfData(null)} fullWidth maxWidth="xl">
        <DialogTitle>PDF preview (scripts and links off)</DialogTitle>
        <DialogContent dividers sx={{ height: '80vh' }}>
          <ErrorBoundary message="Could not show this PDF">
            <Suspense fallback={<Typography>Loading viewer…</Typography>}>
              {pdfData && <PdfViewer data={pdfData} />}
            </Suspense>
          </ErrorBoundary>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPdfData(null)}>Close</Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}

const MATCH_CHIP = { yes: { color: 'success', mark: '✓' }, no: { color: 'error', mark: '✗' }, unclear: { color: 'default', mark: '?' } };

// The AI's verdict on an upload (api/src/lib/ai.js). It only advises: the admin decides.
function AiCheck({ ai, running, error, onRun }) {
  const message = aiCheckMessage(ai);
  const button = (
    <Button size="small" color="inherit" onClick={onRun} loading={running}>
      {message ? 'Run again' : 'Run AI check'}
    </Button>
  );
  return (
    <>
      {message ? (
        <Alert severity={message.severity} sx={{ mt: 1 }} action={button}>
          <Typography variant="body2" sx={{ fontWeight: 500 }}>
            {message.title}
          </Typography>
          <ul style={{ margin: '4px 0', paddingLeft: 20 }}>
            {message.reasons.map((reason) => (
              <li key={reason}>
                <Typography variant="body2">{reason}</Typography>
              </li>
            ))}
          </ul>
          {message.matches.length > 0 && (
            <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, my: 0.5 }}>
              {message.matches.map(({ field, value }) => (
                <Chip
                  key={field}
                  size="small"
                  variant="outlined"
                  color={MATCH_CHIP[value].color}
                  label={`${field} ${MATCH_CHIP[value].mark}`}
                  title={value === 'unclear' ? 'The file does not say' : value === 'yes' ? 'Matches' : 'Does not match'}
                />
              ))}
            </Stack>
          )}
          {message.footer && (
            <Typography variant="caption" color="text.secondary">
              {message.footer}
            </Typography>
          )}
        </Alert>
      ) : (
        <Stack direction="row" sx={{ mt: 1, alignItems: 'center', gap: 1 }}>
          <Typography variant="body2" color="text.secondary">
            No AI check yet.
          </Typography>
          {button}
        </Stack>
      )}
      {error && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {error.message}
        </Alert>
      )}
    </>
  );
}

// Pick a course, then fix or remove any syllabus listed under it (scraped or uploaded).
function Published({ token, scope }) {
  const { school: picked } = useSchool();
  const school = picked || { key: DEFAULT_SCHOOL, name: 'George Mason University', short: 'GMU' };
  const [course, setCourse] = useState('');
  const { known } = useCourseLookup(course, school.key);
  const { data, isFetching, error } = useQuery({
    queryKey: ['admin-course', scope, known?.code],
    queryFn: () => api.adminCourse(known.code, token),
    enabled: Boolean(known),
  });

  return (
    <>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        Choose a course to move a syllabus to the right course, fix its term, section or professors, or take it
        down. Fixes to scraped syllabi stick: the weekly scrape won&apos;t undo them.
      </Typography>
      <CourseField school={school.key} value={course} onChange={setCourse} />
      {error && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {error.message}
        </Alert>
      )}
      {known && data && !isFetching && data.offerings.length === 0 && (
        <Alert severity="info" sx={{ mt: 2 }}>
          No syllabi listed for {known.display}.
        </Alert>
      )}
      <Stack spacing={3} sx={{ mt: 3 }}>
        {data &&
          groupByTerm(data.offerings).map((group) => (
            <div key={group.termKey}>
              <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
                {group.label}
              </Typography>
              <Stack spacing={1}>
                {group.offerings.map((offering) => (
                  <OfferingRow key={offering.id} code={data.code} offering={offering} token={token} />
                ))}
              </Stack>
            </div>
          ))}
      </Stack>
    </>
  );
}

// Merges two spellings of one professor ("Gonzalez Hernandez, A" and "González, Ana")
// on every syllabus at once. A preview comes first; nothing changes until "Merge".
// "Refresh now": starts the Scrape syllabi workflow for this site through the API, then
// checks on it every 15 seconds until it ends.
function SiteData({ token, scope }) {
  const queryClient = useQueryClient();
  const [startedAt, setStartedAt] = useState(null);
  const { data: status } = useQuery({ queryKey: ['status'], queryFn: api.status });
  const { data, error } = useQuery({
    queryKey: ['scrape', scope],
    queryFn: () => api.scrapeStatus(token),
    // GitHub takes a few seconds to list a new run, so keep checking right after a start too.
    refetchInterval: (query) =>
      query.state.data?.run?.running || (startedAt && Date.now() - startedAt < 60000) ? 15000 : false,
  });
  const start = useMutation({
    mutationFn: () => api.startScrape(token),
    onSuccess: () => {
      setStartedAt(Date.now());
      queryClient.invalidateQueries({ queryKey: ['scrape'] });
    },
  });
  const run = data?.run;
  const updated = updatedLabel(status?.lastUpdated);

  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
        Refresh syllabi
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        Runs the Scrape syllabi workflow for {data?.environment ? `the ${data.environment} site` : 'this site'} now
        instead of waiting for Monday. It reads the GMU catalog and the archived syllabi pages and takes about 10
        minutes. {updated && `Site last updated ${updated}.`}
      </Typography>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error.message}</Alert>}
      {data && !data.enabled && (
        <Alert severity="info" sx={{ mb: 2 }}>
          Not set up on this site: add the GH_DISPATCH_TOKEN secret (docs/DEPLOY.md). Until then, use Actions → Scrape
          syllabi → Run workflow on GitHub.
        </Alert>
      )}
      {start.error && <Alert severity="error" sx={{ mb: 2 }}>{start.error.message}</Alert>}
      {start.isSuccess && !run?.running && (
        <Alert severity="success" sx={{ mb: 2 }}>Scrape started. It shows up here in a few seconds.</Alert>
      )}
      <Stack direction="row" spacing={2} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Button
          variant="contained"
          onClick={() => start.mutate()}
          disabled={!data?.enabled || run?.running || start.isPending}
        >
          Refresh now
        </Button>
        {run && (
          <Typography variant="body2" color="text.secondary">
            {scrapeRunMessage(run)}
            {run.url && (
              <>
                {' · '}
                <Link href={run.url} target="_blank" rel="noopener">
                  View on GitHub
                </Link>
              </>
            )}
          </Typography>
        )}
      </Stack>
    </Paper>
  );
}

function Professors({ token, scope }) {
  const queryClient = useQueryClient();
  const [from, setFrom] = useState(null);
  const [into, setInto] = useState('');
  const [preview, setPreview] = useState(null);
  const [merged, setMerged] = useState(null);
  // Names are per school: the header's school picks whose professors are listed and merged.
  const { school: picked } = useSchool();
  const school = picked || { key: DEFAULT_SCHOOL, name: 'George Mason University', short: 'GMU' };
  const { data, error } = useQuery({
    queryKey: ['admin-professors', scope, school.key],
    queryFn: () => api.adminProfessors(token, school.key),
  });
  const professors = useMemo(() => data?.professors || [], [data]);
  const byName = useMemo(() => new Map(professors.map((p) => [p.name, p])), [professors]);
  const groups = useMemo(() => likelySpellings(professors.map((p) => p.name)), [professors]);

  const choose = (nextFrom, nextInto) => {
    setFrom(nextFrom);
    setInto(nextInto);
    setPreview(null);
    setMerged(null);
  };
  const check = useMutation({
    mutationFn: () => api.mergeProfessors({ from, into, school: school.key }, token),
    onSuccess: (result) => setPreview(result.changes),
  });
  const merge = useMutation({
    mutationFn: () => api.mergeProfessors({ from, into, apply: true, school: school.key }, token),
    onSuccess: async (result) => {
      setMerged({ from, into, count: result.changes.length });
      setFrom(null);
      setInto('');
      setPreview(null);
      await Promise.all(
        ['admin-professors', 'admin-course', 'course', 'courses', 'professors', 'search'].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] })
        )
      );
    },
  });
  const describe = (name) => {
    const p = byName.get(name);
    return p ? `${countLabel(p.count, 'syllabus', 'syllabi')} · ${p.courses.join(', ')}` : 'New spelling';
  };
  const failure = error || check.error || merge.error;

  return (
    <>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        Merge two spellings of one professor on every syllabus at once. Pick the spelling to replace and the one to
        keep (or type the full name). Scraped syllabi keep the fix, like edits in Published syllabi.
      </Typography>
      {groups.length > 0 && (
        <Stack direction="row" sx={{ mb: 2, flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            Possible duplicates:
          </Typography>
          {groups.map(([keep, ...others]) =>
            others.map((other) => (
              <Chip key={other} size="small" label={`${other} → ${keep}`} onClick={() => choose(other, keep)} />
            ))
          )}
        </Stack>
      )}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <Autocomplete
          sx={{ flex: 1 }}
          options={professors.map((p) => p.name)}
          value={from}
          onChange={(_, next) => choose(next, into)}
          renderOption={({ key, ...props }, name) => (
            <li key={key} {...props}>
              <span>
                <strong>{name}</strong>
                <Typography component="span" variant="body2" color="text.secondary">
                  &nbsp;· {describe(name)}
                </Typography>
              </span>
            </li>
          )}
          renderInput={(params) => (
            <TextField {...params} label="Replace this spelling" helperText={from ? describe(from) : ' '} />
          )}
        />
        <Autocomplete
          sx={{ flex: 1 }}
          freeSolo
          options={professors.map((p) => p.name).filter((name) => name !== from)}
          inputValue={into}
          onInputChange={(_, next) => {
            setInto(next);
            setPreview(null);
          }}
          renderInput={(params) => (
            <TextField
              {...params}
              label="With this name"
              placeholder="Last, First"
              helperText={into.trim() ? describe(into.trim()) : 'Last name, first name'}
            />
          )}
        />
      </Stack>
      {failure && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {failure.message}
        </Alert>
      )}
      {merged && (
        <Alert severity="success" sx={{ mt: 2 }}>
          Merged &quot;{merged.from}&quot; into &quot;{merged.into}&quot; on {merged.count}{' '}
          {pluralize(merged.count, 'syllabus', 'syllabi')}.
        </Alert>
      )}
      {preview ? (
        <Paper variant="outlined" sx={{ mt: 2, p: 2 }}>
          <Typography sx={{ fontWeight: 500, mb: 1 }}>
            {countLabel(preview.length, 'syllabus', 'syllabi')} will change:
          </Typography>
          <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 3 }}>
            {preview.map((c) => (
              <Typography component="li" variant="body2" key={`${c.code}-${c.term}-${c.section}-${c.before.join()}`}>
                {displayCourse(c.code)} {c.term}, section {c.section}: {c.before.join('; ')} → {c.after.join('; ')}
              </Typography>
            ))}
          </Stack>
          <Stack direction="row" spacing={1} sx={{ mt: 2 }}>
            <Button variant="contained" onClick={() => merge.mutate()} loading={merge.isPending}>
              Merge
            </Button>
            <Button onClick={() => setPreview(null)}>Cancel</Button>
          </Stack>
        </Paper>
      ) : (
        <Button
          variant="contained"
          sx={{ mt: 2 }}
          disabled={!from || !into.trim()}
          onClick={() => check.mutate()}
          loading={check.isPending}
        >
          Preview merge
        </Button>
      )}
    </>
  );
}

const SOURCES = {
  upload: 'Student upload',
  'gmu-cs': 'Scraped',
  'gmu-cs-filename': 'Scraped (from file name)',
  'gmu-math': 'Scraped (Math)',
  'gmu-math-filename': 'Scraped (Math, from file name)',
  'gmu-cos': 'Scraped (College of Science)',
  'gmu-cehd': 'Scraped (CEHD)',
  'gmu-chss': 'Scraped (CHSS)',
  'gmu-masonkorea': 'Scraped (Mason Korea)',
  'gmu-seor': 'Scraped (SEOR)',
  'gmu-law': 'Scraped (Scalia Law)',
  'gmu-ece': 'Scraped (ECE, Internet Archive)',
  'gmu-ite': 'Scraped (IT/AIT, Internet Archive)',
  'gmu-ist': 'Scraped (IST, Internet Archive)',
  'gmu-schar': 'Scraped (Schar)',
  'gmu-discover': 'Found on a GMU page (read from the file)',
};

function OfferingRow({ code, offering, token }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [form, setForm] = useState(null);
  const refresh = () =>
    Promise.all(
      ['admin-course', 'course', 'courses', 'professors', 'search'].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] })
      )
    );

  const save = useMutation({
    mutationFn: () => api.updateOffering({ code, id: offering.id, ...form }, token),
    onSuccess: async () => {
      setEditing(false);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteOffering({ code, id: offering.id }, token),
    onSuccess: refresh,
  });

  function startEditing() {
    setForm({
      course: displayCourse(code),
      term: offering.termKey,
      section: offering.section,
      instructors: offering.instructors.join('; '),
      title: '',
    });
    setConfirming(false);
    setEditing(true);
  }

  return (
    <Card variant="outlined">
      <CardContent sx={{ pb: 1 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          <Typography sx={{ fontWeight: 500 }}>{offering.instructors.join('; ')}</Typography>
          <Chip size="small" label={`Section ${offering.section}`} />
          <Chip size="small" variant="outlined" label={SOURCES[offering.source] || offering.source} />
          {offering.linked && <Chip size="small" variant="outlined" label="Linked" />}
          <Link href={syllabusUrl(offering.fileId)} target="_blank" rel="noopener" variant="body2">
            View syllabus
          </Link>
        </Stack>
        {editing && <DetailFields form={form} setForm={setForm} school={schoolOf(code)} professorsField="instructors" />}
        {(save.error || remove.error) && (
          <Alert severity="error" sx={{ mt: 1 }}>
            {(save.error || remove.error).message}
          </Alert>
        )}
        {confirming && (
          <Alert severity="warning" sx={{ mt: 1 }}>
            Take this syllabus off the site? This can&apos;t be undone from here.
          </Alert>
        )}
      </CardContent>
      <CardActions>
        {editing ? (
          <>
            <Button variant="contained" onClick={() => save.mutate()} loading={save.isPending}>
              Save
            </Button>
            <Button onClick={() => setEditing(false)}>Cancel</Button>
          </>
        ) : confirming ? (
          <>
            <Button variant="contained" color="error" onClick={() => remove.mutate()} loading={remove.isPending}>
              Yes, delete
            </Button>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
          </>
        ) : (
          <>
            <Button onClick={startEditing}>Edit</Button>
            <Button onClick={() => setSummaryOpen(true)}>{hasSummary(offering.summary?.summary) ? 'Summary' : 'Add summary'}</Button>
            <Button color="error" onClick={() => setConfirming(true)}>
              Delete
            </Button>
          </>
        )}
      </CardActions>
      {summaryOpen && (
        <SummaryEditor
          fileId={offering.fileId}
          record={offering.summary}
          token={token}
          onClose={() => setSummaryOpen(false)}
          onSaved={refresh}
        />
      )}
    </Card>
  );
}

const SUMMARY_FIELDS = [
  { field: 'overview', label: 'Overview', rows: 3 },
  { field: 'topics', label: 'Topics (one per line)', rows: 4 },
  { field: 'tools', label: 'Languages and tools (one per line)', rows: 2 },
  { field: 'grading', label: 'Grading (one per line, e.g. "Projects: 40%")', rows: 4 },
  { field: 'workload', label: 'Workload (one per line)', rows: 3 },
  { field: 'textbooks', label: 'Textbooks (one per line)', rows: 2 },
  { field: 'prerequisites', label: 'Background and prerequisites', rows: 2 },
  ...POLICIES.map(({ field, label }) => ({ field, label: `${label} policy`, rows: 2 })),
];

// Edit a syllabus summary by hand, or ask the AI for a new one. Cross-listed
// syllabi share one file, so a change shows under every course that lists it.
function SummaryEditor({ fileId, record, token, onClose, onSaved }) {
  const [form, setForm] = useState(() => summaryToForm(record?.summary));
  const save = useMutation({
    mutationFn: () => api.saveSummary(fileId, formToSummary(form), token),
    onSuccess: async () => {
      await onSaved();
      onClose();
    },
  });
  const regenerate = useMutation({
    mutationFn: () => api.regenerateSummary(fileId, token),
    onSuccess: async (fresh) => {
      setForm(summaryToForm(fresh.summary));
      await onSaved();
    },
  });
  const busy = save.isPending || regenerate.isPending;

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle>Syllabus summary</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {record ? summaryCredit(record) : 'No summary yet. Regenerate asks the AI for one.'}
          {record?.editedBy && ` (${record.editedBy})`}. Students see this on the course page.
        </Typography>
        <Stack spacing={2}>
          {SUMMARY_FIELDS.map(({ field, label, rows }) => (
            <TextField
              key={field}
              label={label}
              value={form[field]}
              onChange={(e) => setForm({ ...form, [field]: e.target.value })}
              multiline
              minRows={rows}
              disabled={busy}
            />
          ))}
        </Stack>
        {(save.error || regenerate.error) && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {(save.error || regenerate.error).message}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => regenerate.mutate()} loading={regenerate.isPending} disabled={save.isPending}>
          Regenerate
        </Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={() => save.mutate()} loading={save.isPending} disabled={regenerate.isPending}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
