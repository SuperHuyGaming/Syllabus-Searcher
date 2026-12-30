import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, Card, Chip, InputAdornment, Link, Stack, TextField, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import Highlight, { searchTerms } from './Highlight';
import { api, syllabusUrl } from '../api';
import { excerpt } from '../lib/excerpt';
import { previewFileId } from '../lib/preview';
import { pillSearchButtonSx, pillSearchSx } from '../theme';

const FIRST = 3;
const EXAMPLES = ['Is there a final exam?', 'Can I turn work in late?', 'Is attendance graded?'];
// Marking these would light up every line.
const COMMON = new Set(
  'about and any are can did does for from get has have how into much need our should that the there this turn use was what when where which who will with work you your'.split(' ')
);

// A student's question, answered with the parts of the course's own syllabi that fit it best. It quotes
// and never writes an answer of its own, so there is nothing to make up.
export default function AskCourse({ code, display, offerings, onPreview }) {
  const [draft, setDraft] = useState('');
  const [question, setQuestion] = useState('');
  const [all, setAll] = useState(false);
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'));
  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['passages', code, question],
    queryFn: () => api.passages(code, question),
    enabled: question.length >= 3,
  });
  if (offerings.length === 0) return null;

  const ask = (text) => {
    const trimmed = text.trim();
    setDraft(text);
    if (trimmed.length < 3) return;
    if (trimmed === question && error) refetch();
    setQuestion(trimmed);
    setAll(false);
  };
  const passages = data?.passages || [];
  const terms = searchTerms(question.replace(/[?!.,]/g, ' ')).filter((t) => t.length > 2 && !COMMON.has(t.toLowerCase()));

  return (
    <Card component="section" aria-labelledby="ask-heading" sx={{ mb: { xs: 2, sm: 3 }, p: { xs: 2, sm: 2.5 } }}>
      <Typography id="ask-heading" variant="h6" component="h2">
        Ask about this course
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        See what past syllabi say, in their own words.
      </Typography>
      <Box
        component="form"
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft);
        }}
      >
        <TextField
          fullWidth
          placeholder="Is there a final exam?"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          slotProps={{
            htmlInput: { 'aria-label': `Your question about ${display}`, minLength: 3, maxLength: 200, required: true, enterKeyHint: 'search' },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon sx={{ color: 'text.secondary' }} />
                </InputAdornment>
              ),
              endAdornment: (
                <InputAdornment position="end">
                  <Button type="submit" variant="contained" disabled={isFetching} sx={pillSearchButtonSx}>
                    Ask
                  </Button>
                </InputAdornment>
              ),
            },
          }}
          sx={pillSearchSx}
        />
      </Box>
      {!question && (
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mt: 1.5 }}>
          {EXAMPLES.map((text) => (
            <Chip key={text} label={text} variant="outlined" clickable onClick={() => ask(text)} />
          ))}
        </Stack>
      )}
      {error && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {error.message}
        </Alert>
      )}
      {/* Always on the page, so screen readers hear the result when it arrives. */}
      <Box role="status">
        {isFetching && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            Reading the syllabi…
          </Typography>
        )}
        {data && !isFetching && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            {passages.length
              ? `What fits “${question}” best. Rules change by term and professor, so check the newest syllabus.`
              : `No syllabus on file for this course mentions “${question}”. Try other words.`}
          </Typography>
        )}
      </Box>
      {!isFetching &&
        passages.slice(0, all ? passages.length : FIRST).map((passage, i) => (
          <Passage
            key={`${passage.fileId}-${i}`}
            passage={passage}
            terms={terms}
            offering={offerings.find((o) => o.fileId === passage.fileId)}
            onPreview={onPreview}
            isPhone={isPhone}
          />
        ))}
      {!isFetching && !all && passages.length > FIRST && (
        <Button onClick={() => setAll(true)} sx={{ mt: 1.5, minHeight: 44 }}>
          Show {passages.length - FIRST} more
        </Button>
      )}
    </Card>
  );
}

function Passage({ passage, terms, offering, onPreview, isPhone }) {
  const [whole, setWhole] = useState(false);
  const text = passage.text.replace(/\s+/g, ' ').trim();
  const short = excerpt(text, terms);
  const label = [passage.instructors?.join(', '), passage.termLabel, passage.section && `Section ${passage.section}`]
    .filter(Boolean)
    .join(' · ');
  const fileId = offering && previewFileId(offering);
  const open = fileId
    ? { component: 'button', type: 'button', onClick: () => onPreview({ fileId, offering }) }
    : // Phones open it in the same tab, so Back returns to the course (as in SyllabusButtons).
      { href: syllabusUrl(passage.fileId), ...(!isPhone && { target: '_blank', rel: 'noopener' }) };
  return (
    <Box sx={{ mt: 2, pt: 2, borderTop: 1, borderColor: 'divider' }}>
      <Link
        {...open}
        aria-label={`Open the syllabus: ${label || 'unnamed'}`}
        sx={{ fontWeight: 600, fontSize: '0.95rem', textAlign: 'left', display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 0 } }}
      >
        {label || 'Open the syllabus'}
      </Link>
      <Typography component="blockquote" variant="body2" sx={{ m: 0, mt: 0.5, maxWidth: '75ch', overflowWrap: 'anywhere' }}>
        <Highlight text={whole ? text : short} terms={terms} />
      </Typography>
      {short !== text && (
        <Button size="small" aria-expanded={whole} onClick={() => setWhole(!whole)} sx={{ ml: -0.75, minHeight: { xs: 44, sm: 32 } }}>
          {whole ? 'Less' : 'More'}
        </Button>
      )}
    </Box>
  );
}
