import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Autocomplete,
  Box,
  Button,
  Card,
  Chip,
  Divider,
  InputAdornment,
  Link,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { keyframes } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import { NO_SCHOOLS_TEXT, describeOption, renderSearchOption, toSchoolOption, useSlashFocus } from './HomeSearch';
import OfferingRow from './OfferingRow';
import { schoolHome, useSchool } from './School';
import { api } from '../api';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { matchSchools } from '../lib/suggest';
import { hasSummary } from '../lib/summary';
import { groupByTerm } from '../lib/terms';
import { RADIUS, SERIF, goldDotSx, pillSearchButtonSx } from '../theme';

const previewRise = keyframes`
  from {
    opacity: 0;
    transform: translateY(12px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
`;

// Focused first-visit landing on a calm plain ground: one serif headline, one school
// search pill, a quiet GMU link, and a live read-only slice of CS 310 peeking below.
export default function LandingHero() {
  const { schools, setSchool } = useSchool();
  const navigate = useNavigate();
  const [input, setInput] = useState('');
  const inputRef = useRef(null);

  const { data: previewCourse, isError } = useQuery({
    queryKey: ['course', 'CS310'],
    queryFn: () => (api.course ? api.course('CS310') : null),
    retry: false,
  });

  useSlashFocus(inputRef);

  const selectSchool = (key) => {
    setInput('');
    setSchool(key);
    navigate(schoolHome(key));
  };

  const options = matchSchools(schools, input).map(toSchoolOption);

  return (
    <Box
      component="section"
      aria-label="Find a syllabus"
      sx={{
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        px: { xs: 2, sm: 3, md: 4 },
        pt: { xs: '8vh', sm: '11vh', md: '14vh' },
        pb: { xs: 5, sm: 7 },
      }}
    >
      <Box
        sx={{
          width: '100%',
          maxWidth: 720,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
        }}
      >
        <Typography
          variant="h1"
          sx={{
            fontFamily: SERIF,
            fontWeight: 600,
            color: 'text.primary',
            fontSize: 'clamp(40px, 6vw, 72px)',
            lineHeight: 1.05,
            letterSpacing: '-0.025em',
            maxWidth: '14ch',
            textWrap: 'balance',
            mb: 2,
          }}
        >
          Find a syllabus at your school
        </Typography>

        <Typography
          sx={{
            color: 'text.secondary',
            fontSize: { xs: '1rem', sm: '1.125rem' },
            lineHeight: 1.5,
            maxWidth: '52ch',
            mb: { xs: 3, sm: 4 },
          }}
        >
          Past syllabi, grading breakdowns and policies shared by students.
        </Typography>

        <Box
          component="form"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (input.trim() && options.length > 0) selectSchool(options[0].item.key);
            else inputRef.current?.focus();
          }}
          sx={{ width: '100%', maxWidth: 640 }}
        >
          <Autocomplete
            id="home-search"
            options={options}
            value={null}
            inputValue={input}
            onInputChange={(_, next, reason) => reason !== 'reset' && setInput(next)}
            onChange={(_, option) => option && selectSchool(option.item.key)}
            filterOptions={(x) => x}
            getOptionLabel={(o) => describeOption(o).title}
            getOptionKey={(o) => o.key}
            isOptionEqualToValue={(a, b) => a.key === b.key}
            autoHighlight
            forcePopupIcon={false}
            noOptionsText={NO_SCHOOLS_TEXT}
            renderOption={renderSearchOption}
            renderInput={(params) => (
              <TextField
                {...params}
                inputRef={inputRef}
                placeholder="Enter your school"
                slotProps={{
                  ...params.slotProps,
                  input: {
                    ...(params.slotProps?.input ?? params.InputProps),
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon sx={{ color: 'text.secondary' }} />
                      </InputAdornment>
                    ),
                    endAdornment: (
                      <>
                        {(params.slotProps?.input ?? params.InputProps)?.endAdornment}
                        <InputAdornment position="end">
                          <Button
                            type="submit"
                            variant="contained"
                            sx={{ ...pillSearchButtonSx, minHeight: { xs: 42, sm: 44 } }}
                          >
                            Search
                          </Button>
                        </InputAdornment>
                      </>
                    ),
                  },
                  htmlInput: {
                    ...(params.slotProps?.htmlInput ?? params.inputProps),
                    'aria-label': 'Your school',
                  },
                }}
                sx={(theme) => ({
                  '& .MuiOutlinedInput-root': {
                    bgcolor: '#ffffff',
                    color: 'text.primary',
                    borderRadius: `${RADIUS.pill}px`,
                    minHeight: { xs: 54, sm: 58 },
                    pl: { xs: 1.5, sm: 2.25 },
                    pr: '7px !important',
                    fontSize: { xs: '0.95rem', sm: '1.05rem' },
                    boxShadow: '0 1px 2px rgba(16, 32, 26, 0.06), 0 8px 24px rgba(16, 32, 26, 0.08)',
                    transition: 'box-shadow 180ms ease, border-color 180ms ease',
                    ...theme.applyStyles('dark', {
                      bgcolor: '#151d18',
                      boxShadow: '0 1px 2px rgba(0, 0, 0, 0.28), 0 8px 24px rgba(0, 0, 0, 0.32)',
                    }),
                  },
                  '& .MuiOutlinedInput-notchedOutline': {
                    borderColor: 'var(--mui-palette-surface-line)',
                  },
                  '& .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': {
                    borderColor: 'var(--mui-palette-surface-lineStrong)',
                  },
                  '& .MuiOutlinedInput-root.Mui-focused': {
                    boxShadow:
                      '0 0 0 3px color-mix(in oklab, var(--mui-palette-primary-main) 20%, transparent), 0 8px 24px rgba(16, 32, 26, 0.08)',
                  },
                  '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': {
                    borderColor: 'primary.main',
                    borderWidth: 2,
                  },
                  '& .MuiAutocomplete-clearIndicator': { color: 'text.secondary' },
                  '& input::placeholder': { color: 'text.secondary', opacity: 0.85 },
                })}
              />
            )}
            sx={{ width: '100%' }}
          />
        </Box>

        <Link
          component="button"
          type="button"
          onClick={() => selectSchool(DEFAULT_SCHOOL)}
          sx={{
            mt: 2,
            color: 'primary.main',
            fontSize: '0.9375rem',
            fontWeight: 500,
            px: 1.5,
            py: 1,
            minHeight: 44,
            borderRadius: `${RADIUS.sm}px`,
            textUnderlineOffset: '4px',
          }}
        >
          Browse George Mason University
        </Link>
      </Box>

      {!isError && previewCourse?.offerings?.length > 0 && <CoursePreview course={previewCourse} />}
    </Box>
  );
}

// Decorative peek of a real course page using the actual OfferingRow + SyllabusSummary + GradingMix.
function CoursePreview({ course }) {
  const offerings = course.offerings || [];
  const featured =
    offerings.find((o) => hasSummary(o.summary?.summary) && o.summary.summary.grading?.length > 0) ||
    offerings.find((o) => hasSummary(o.summary?.summary)) ||
    offerings[0];

  if (!featured) return null;

  const terms = groupByTerm(offerings);
  const featuredGroup = terms.find((t) => t.offerings.includes(featured)) || terms[0];
  if (!featuredGroup) return null;

  // Put the featured (expanded) offering first inside its term slice, followed by a sibling row if present.
  const rows = [featured, ...featuredGroup.offerings.filter((o) => o !== featured)].slice(0, 2);

  return (
    <Box
      aria-hidden="true"
      inert
      data-testid="landing-course-preview"
      sx={{
        width: '100%',
        maxWidth: 1040,
        mt: { xs: 5, sm: 6 },
        textAlign: 'left',
        pointerEvents: 'none',
        userSelect: 'none',
        borderRadius: '16px',
        border: 1,
        borderColor: 'surface.line',
        bgcolor: 'background.paper',
        boxShadow: 'var(--mui-palette-shadow-card)',
        maxHeight: { xs: 560, sm: 620 },
        overflow: 'hidden',
        maskImage: 'linear-gradient(to bottom, #000 72%, transparent 100%)',
        WebkitMaskImage: 'linear-gradient(to bottom, #000 72%, transparent 100%)',
        animation: `${previewRise} 420ms cubic-bezier(0.2, 0.7, 0.2, 1) both`,
        '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
      }}
    >
      <Box sx={{ p: { xs: 2, sm: 3 } }}>
        <Stack
          direction="row"
          sx={{
            alignItems: 'baseline',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 1.5,
            pb: 1.5,
            mb: 2,
            borderBottom: 1,
            borderColor: 'divider',
          }}
        >
          <Box>
            <Stack direction="row" sx={{ alignItems: 'center', gap: 1.25, flexWrap: 'wrap' }}>
              <Typography component="p" sx={{ fontWeight: 700, fontSize: { xs: '1.35rem', sm: '1.6rem' }, letterSpacing: '-0.02em' }}>
                {course.display}
              </Typography>
              {course.credits && (
                <Chip
                  size="small"
                  label={countLabel(course.credits, 'credit')}
                  sx={{ bgcolor: 'surface.soft', color: 'primary.main', borderColor: 'transparent' }}
                />
              )}
            </Stack>
            <Typography component="p" color="text.secondary" sx={{ fontSize: { xs: '1rem', sm: '1.125rem' }, fontWeight: 500, mt: 0.25 }}>
              {course.title}
            </Typography>
          </Box>
          <Typography variant="body2" color="text.secondary">
            George Mason University · CS
          </Typography>
        </Stack>

        <Stack direction="row" sx={{ alignItems: 'center', gap: 1.25, mb: 1.25 }}>
          <Box aria-hidden sx={goldDotSx} />
          <Typography component="p" variant="h6">
            {featuredGroup.label}
          </Typography>
          <Chip size="small" variant="outlined" label={countLabel(featuredGroup.offerings.length, 'syllabus', 'syllabi')} />
        </Stack>

        <Card variant="outlined" sx={{ boxShadow: 'none' }}>
          {rows.map((o, i) => (
            <Box key={o.fileId + o.section}>
              {i > 0 && <Divider />}
              <OfferingRow
                offering={o}
                courseCode={course.code}
                courseDisplay={course.display}
                defaultOpen={o === featured}
              />
            </Box>
          ))}
        </Card>
      </Box>
    </Box>
  );
}
