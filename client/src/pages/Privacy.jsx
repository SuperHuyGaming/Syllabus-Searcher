import { useState } from 'react';
import { Alert, Box, Button, Paper, Stack, Typography } from '@mui/material';
import { browserDeclines, isOptedOut, setOptOut } from '../lib/analytics';
import { SITE_NAME, usePageMeta } from '../lib/seo';
import { eyebrowAccentSx, eyebrowSx } from '../theme';

// What the site measures, and a switch to stop it in this browser.
export default function Privacy() {
  usePageMeta({
    title: `Privacy · ${SITE_NAME}`,
    description: 'What findmysyllabus counts about how the site is used, and how to turn it off in your browser.',
    canonical: '/privacy',
  });
  const [optedOut, setOptedOut] = useState(() => isOptedOut());
  const declines = browserDeclines();

  const toggle = () => {
    setOptOut(!optedOut);
    setOptedOut(!optedOut);
  };

  return (
    <Box sx={{ maxWidth: 740, mx: 'auto' }}>
      <Box sx={{ mb: 3 }}>
        <Typography sx={{ ...eyebrowSx, mb: 1 }}>Site analytics · transparency</Typography>
        <Box aria-hidden sx={eyebrowAccentSx} />
        <Typography variant="h2" component="h1">
          Privacy
        </Typography>
      </Box>

      <Stack spacing={2.5}>
        <Typography>
          findmysyllabus counts how the site is used so we can see what helps students and show sponsors how
          many people use it. We only ever share totals (for example, visitors per month or average time on the
          site), never anything about a single visitor.
        </Typography>
        <Box component="ul" sx={{ m: 0, pl: 3, '& li': { mb: 0.75 } }}>
          <li>
            <strong>What we count:</strong> pages viewed, visits, how long a page was open on screen, which courses
            are looked at, and which website sent you here (only its name, like google.com).
          </li>
          <li>
            <strong>How:</strong> your browser keeps a random ID so a return visit isn&apos;t counted as a new person. It
            isn&apos;t linked to your name, email or school account. The visitor count in the footer uses the same ID.
          </li>
          <li>
            <strong>What usage counting doesn&apos;t record:</strong> names, emails, IP addresses or advertising cookies.
            We don&apos;t sell or share data about individual visitors.
          </li>
          <li>
            <strong>How long:</strong> the records used to count unique visitors are deleted automatically after about
            40 days; only daily and monthly totals are kept.
          </li>
          <li>
            <strong>Questions about a course:</strong> an AI model run by Cloudflare, which hosts part of this site, reads
            your question to find the right part of a syllabus. The answer is kept for about an hour so the next person
            gets it faster, without anything about who asked.
          </li>
        </Box>
        <Paper variant="outlined" sx={{ p: 2.5 }}>
          <Stack spacing={1.5}>
            {declines ? (
              <Alert severity="info">
                Your browser asks sites not to track it (Global Privacy Control or Do Not Track), so nothing is counted.
              </Alert>
            ) : (
              <Typography>
                {optedOut ? 'You have turned off usage counting in this browser.' : 'Usage counting is on in this browser.'}
              </Typography>
            )}
            {!declines && (
              <Box>
                <Button variant="outlined" onClick={toggle}>
                  {optedOut ? 'Turn counting back on' : 'Turn off counting in this browser'}
                </Button>
              </Box>
            )}
          </Stack>
        </Paper>
        <Typography variant="body2" color="text.secondary">
          Uploading a syllabus is covered separately: uploads are reviewed by an admin before they appear. Questions
          or removal requests: use the removal link on any course page.
        </Typography>
      </Stack>
    </Box>
  );
}
