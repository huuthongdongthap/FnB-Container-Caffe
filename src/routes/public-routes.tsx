import React from 'react';
import { Route, Navigate } from 'react-router-dom';
import { ErrorBoundary } from '@/components/shared/ErrorBoundary';
import { ProtectedRoute, SAAS_ONBOARD_ROLES } from '@/components/auth/ProtectedRoute';

/** Wraps a route element in ErrorBoundary so a crash in one route doesn't take down the whole SPA. */
function guarded(element: React.ReactNode): React.ReactNode {
  return <ErrorBoundary>{element}</ErrorBoundary>;
}

const HomePage = React.lazy(() => import('@/pages/home'));
const MenuPage = React.lazy(() => import('@/pages/menu'));
const CheckoutPage = React.lazy(() => import('@/pages/checkout'));
const OrderSuccessPage = React.lazy(() => import('@/pages/order-success'));
const LoyaltyPage = React.lazy(() => import('@/pages/loyalty'));
const ReferralPage = React.lazy(() => import('@/pages/referral'));
const EventsPage = React.lazy(() => import('@/pages/events'));
const AccountPage = React.lazy(() => import('@/pages/account'));
const TableCheckinPage = React.lazy(() => import('@/pages/TableCheckin'));
const PricingPage = React.lazy(() => import('@/pages/saas/pricing'));
const SaasSignupPage = React.lazy(() => import('@/pages/saas/signup'));
const TenantStorefrontPage = React.lazy(() => import('@/pages/saas/storefront'));
const BrandGuideline = React.lazy(() => import('@/pages/BrandGuideline'));
const TableOrder = React.lazy(() => import('@/pages/TableOrder'));
const ContainerPage = React.lazy(() => import('@/pages/container'));
const CustomerDashboard = React.lazy(() => import('@/pages/saas/dashboard'));
const TenantCreate = React.lazy(() => import('@/pages/saas/onboard/tenant-create'));
const OnboardingWizard = React.lazy(() => import('@/pages/saas/onboard'));

const OrderFailureNew = React.lazy(() => import('@/pages/stitch/order-failure'));
const PromotionsNew = React.lazy(() => import('@/pages/stitch/promotions-new'));
const CheckinNew = React.lazy(() => import('@/pages/stitch/checkin-new'));
const ContactNew = React.lazy(() => import('@/pages/stitch/contact-new'));
const TrackOrderNew = React.lazy(() => import('@/pages/stitch/track-order'));
const ReservationNew = React.lazy(() => import('@/pages/stitch/reservation-new'));
const SubscriptionsPage = React.lazy(() => import('@/pages/subscriptions'));
const LoyaltyCalculatorPage = React.lazy(() => import('@/pages/loyalty-calculator'));
const GalleryNew = React.lazy(() => import('@/pages/stitch/gallery-new'));
const OurStory = React.lazy(() => import('@/pages/stitch/our-story'));
const ReviewsPage = React.lazy(() => import('@/pages/ReviewsPage'));
const RegisterPage = React.lazy(() => import('@/pages/register'));
const VerifyEmailPage = React.lazy(() => import('@/pages/verify-email'));
const ForgotPasswordPage = React.lazy(() => import('@/pages/forgot-password'));
const StitchScreenGallery = React.lazy(() => import('@/pages/stitch-screen-gallery'));
const SystemHubPage = React.lazy(() => import('@/pages/SystemHub'));
const RecruitmentPage = React.lazy(() => import('@/pages/RecruitmentPage'));

export const publicRoutes = [
  // Cổng điều hành & Danh mục hệ thống
  <Route key="/hub" path="/hub" element={guarded(<SystemHubPage />)} />,
  <Route key="/portal" path="/portal" element={guarded(<SystemHubPage />)} />,

  // Tab 1: Trang chủ
  <Route key="/" path="/" element={guarded(<HomePage />)} />,
  <Route key="/container" path="/container" element={guarded(<ContainerPage />)} />,

  // Tab 2: Thực đơn
  <Route key="/menu" path="/menu" element={guarded(<MenuPage />)} />,
  <Route key="/menu/:id" path="/menu/:id" element={guarded(<MenuPage />)} />,

  // Tab 3: Đặt bàn
  <Route key="/table-reservation" path="/table-reservation" element={guarded(<ReservationNew />)} />,

  // Tab 4: Ưu đãi
  <Route key="/promotions" path="/promotions" element={guarded(<PromotionsNew />)} />,
  <Route key="/events" path="/events" element={guarded(<EventsPage />)} />,

  // Tab 5: Cá nhân
  <Route key="/account" path="/account" element={guarded(<AccountPage />)} />,
  <Route key="/login" path="/login" element={<Navigate to="/account" replace />} />,
  <Route key="/register" path="/register" element={guarded(<RegisterPage />)} />,
  <Route key="/verify-email" path="/verify-email" element={guarded(<VerifyEmailPage />)} />,
  <Route key="/forgot-password" path="/forgot-password" element={guarded(<ForgotPasswordPage />)} />,
  <Route key="/reset-password" path="/reset-password" element={guarded(<ForgotPasswordPage />)} />,
  <Route key="/loyalty" path="/loyalty" element={guarded(<LoyaltyPage />)} />,
  <Route key="/dang-ky-thanh-vien" path="/dang-ky-thanh-vien" element={<Navigate to="/loyalty" replace />} />,
  <Route key="/referral" path="/referral" element={guarded(<ReferralPage />)} />,
  <Route key="/subscriptions" path="/subscriptions" element={guarded(<SubscriptionsPage />)} />,

  // Các trang chức năng không có tab (checkout, order, checkin...)
  <Route key="/checkout" path="/checkout" element={guarded(<CheckoutPage />)} />,
  <Route key="/order" path="/order" element={guarded(<TableOrder />)} />,
  <Route key="/checkin" path="/checkin" element={guarded(<CheckinNew />)} />,
  <Route key="/track-order" path="/track-order" element={guarded(<TrackOrderNew />)} />,
  <Route key="/order-success" path="/order-success" element={guarded(<OrderSuccessPage />)} />,
  <Route key="/order-failure" path="/order-failure" element={guarded(<OrderFailureNew />)} />,

  // Legacy / other pages
  <Route key="/table-checkin" path="/table-checkin" element={guarded(<TableCheckinPage />)} />,
  <Route key="/about" path="/about" element={guarded(<OurStory />)} />,
  <Route key="/about-us" path="/about-us" element={<Navigate to="/about" replace />} />,
  <Route key="/reviews" path="/reviews" element={guarded(<ReviewsPage />)} />,
  <Route key="/contact" path="/contact" element={guarded(<ContactNew />)} />,
  <Route key="/tuyen-dung" path="/tuyen-dung" element={guarded(<RecruitmentPage />)} />,
  <Route key="/ung-tuyen" path="/ung-tuyen" element={guarded(<RecruitmentPage />)} />,
  <Route key="/brand" path="/brand" element={guarded(<BrandGuideline />)} />,
  <Route key="/brand-guideline" path="/brand-guideline" element={<Navigate to="/brand" replace />} />,
  <Route key="/support" path="/support" element={<Navigate to="/contact" replace />} />,
  <Route key="/privacy" path="/privacy" element={<Navigate to="/about" replace />} />,
  <Route key="/terms" path="/terms" element={<Navigate to="/about" replace />} />,
  <Route key="/gallery" path="/gallery" element={guarded(<GalleryNew />)} />,
  <Route key="/loyalty-calculator" path="/loyalty-calculator" element={guarded(<LoyaltyCalculatorPage />)} />,
  <Route key="/pricing" path="/pricing" element={guarded(<PricingPage />)} />,
  <Route key="/:locale/pricing" path="/:locale/pricing" element={guarded(<PricingPage />)} />,
  <Route key="/saas" path="/saas" element={guarded(<PricingPage />)} />,
  <Route key="/signup" path="/signup" element={guarded(<SaasSignupPage />)} />,
  <Route key="/s/:slug" path="/s/:slug" element={guarded(<TenantStorefrontPage />)} />,
  <Route key="/s/:slug/*" path="/s/:slug/*" element={guarded(<TenantStorefrontPage />)} />,
  <Route key="/saas-protected" element={<ProtectedRoute allowedRoles={SAAS_ONBOARD_ROLES} loginPath="/signup" />}>
    <Route path="/saas/dashboard" element={guarded(<CustomerDashboard />)} />
    <Route path="/saas/onboard/tenant" element={guarded(<TenantCreate />)} />
    <Route path="/saas/onboard" element={guarded(<OnboardingWizard />)} />
  </Route>,
  <Route key="/stitch-gallery-screen-showcase" path="/stitch-gallery-screen-showcase" element={guarded(<StitchScreenGallery />)} />,
  ...['vi', 'en'].flatMap((loc) => [
    <Route key={`/${loc}/order`} path={`/${loc}/order`} element={guarded(<TableOrder />)} />,
  ]),
];