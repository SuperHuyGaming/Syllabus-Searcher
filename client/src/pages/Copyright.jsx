import { Link as RouterLink } from 'react-router-dom';
import { Box, Link, Paper, Stack, Typography } from '@mui/material';
import { DEFAULT_CONTACT_EMAIL } from '../lib/links';
import { SITE_NAME, usePageMeta } from '../lib/seo';
import { eyebrowAccentSx, eyebrowSx } from '../theme';

// Ownership, upload boundaries, and removal instructions for instructors and students.
export default function Copyright() {
  usePageMeta({
    title: `Copyright & removal · ${SITE_NAME}`,
    description:
      'How syllabi are sourced and uploaded on findmysyllabus, and how instructors or schools can request removal.',
    canonical: '/copyright',
  });

  return (
    <Box sx={{ maxWidth: 740, mx: 'auto' }}>
      <Box sx={{ mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>For instructors and students</Typography>
        <Box aria-hidden sx={eyebrowAccentSx} />
        <Typography variant="h2" component="h1">
          Copyright &amp; removal
        </Typography>
      </Box>

      <Stack spacing={2.5}>
        <Typography>
          Syllabi belong to the instructors and schools that wrote them. Most syllabi here are links to files
          schools already publish, such as GMU department pages and Georgia Tech&apos;s public syllabus library; the
          site keeps searchable text and a short summary so they can be found. Some are student uploads that an admin
          reviews first.
        </Typography>

        <Box component="ul" sx={{ m: 0, pl: 3, '& li': { mb: 0.75 } }}>
          <li>
            <strong>Course syllabi only:</strong> uploads must be a course syllabus. Do not upload exams, homework,
            answer keys, copyrighted readings, or non-public Canvas/Blackboard material.
          </li>
          <li>
            <strong>No Studocu or Course Hero files:</strong> files from Studocu and Course Hero are never copied or
            linked.
          </li>
        </Box>

        <Paper variant="outlined" sx={{ p: 2.5 }}>
          <Stack spacing={1.5}>
            <Typography variant="h6" component="h2">
              Requesting removal
            </Typography>
            <Typography>
              To have a syllabus removed, choose &quot;Report a problem&quot; or &quot;I&apos;m the instructor:
              request removal&quot; in the syllabus&apos;s three-dot menu, or email{' '}
              <Link href={`mailto:${DEFAULT_CONTACT_EMAIL}`}>{DEFAULT_CONTACT_EMAIL}</Link>.
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Include the course, term, section, and a link to the syllabus or course page. We aim to remove verified
              requests within 2 business days.
            </Typography>
          </Stack>
        </Paper>

        <Typography variant="body2" color="text.secondary">
          Looking for usage counting or browser tracking details? Read the{' '}
          <Link component={RouterLink} to="/privacy">
            Privacy
          </Link>{' '}
          page.
        </Typography>
      </Stack>
    </Box>
  );
}
