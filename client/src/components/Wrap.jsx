import { Box } from '@mui/material';

// Consistent page container capped at 1200px with equal left/right edges across header, main, and footer.
export default function Wrap({ sx, ...props }) {
  return (
    <Box
      {...props}
      sx={[
        { width: '100%', maxWidth: 1200, mx: 'auto', px: { xs: 2, sm: 3, md: 4 } },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    />
  );
}
