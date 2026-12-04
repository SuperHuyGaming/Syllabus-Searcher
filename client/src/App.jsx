import { lazy, Suspense } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import ErrorBoundary from './components/ErrorBoundary';
import Layout from './components/Layout';
import Home from './pages/Home';
import Course from './pages/Course';
import Upload from './pages/Upload';
import Professors from './pages/Professors';
import Professor from './pages/Professor';
import Search from './pages/Search';
import NotFound from './pages/NotFound';
import Privacy from './pages/Privacy';
import Copyright from './pages/Copyright';

// Only admins load the Supabase auth code.
const Admin = lazy(() => import('./pages/Admin'));

export default function App() {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary resetKey={pathname}>
      <Suspense>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="courses/:code" element={<Course />} />
            <Route path="professors" element={<Professors />} />
            <Route path="professors/:slug" element={<Professor />} />
            <Route path="search" element={<Search />} />
            <Route path="upload" element={<Upload />} />
            <Route path="privacy" element={<Privacy />} />
            <Route path="copyright" element={<Copyright />} />
            <Route path="admin" element={<Admin />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
