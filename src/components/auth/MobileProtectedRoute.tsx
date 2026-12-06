import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { isMobileStaffRole, useMobileAuth } from '@/hooks/use-mobile-auth';

/* ═══════════════════════════════════════════════════════════════════
   MobileProtectedRoute — guards staff mobile/tablet routes.
   Redirects to /mobile/login if no valid staff mobile token/session.
   ═══════════════════════════════════════════════════════════════════ */

interface MobileProtectedRouteProps {
  allowedRoles?: readonly string[];
}

export function MobileProtectedRoute({ allowedRoles }: MobileProtectedRouteProps = {}) {
  const { isAuthenticated, user } = useMobileAuth();
  const location = useLocation();
  const role = String(user?.role || '').trim().toLowerCase();

  if (!isAuthenticated || !isMobileStaffRole(role)) {
    return (
      <Navigate
        to="/mobile/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }

  if (allowedRoles && !allowedRoles.map((r) => r.toLowerCase()).includes(role)) {
    return <Navigate to="/mobile/login" replace />;
  }

  return <Outlet />;
}
