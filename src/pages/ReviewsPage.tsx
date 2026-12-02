/**
 * ReviewsPage — AURA CAFE Guest Reviews
 *
 * Dark navy glassmorphism reviews page matching the Stitch AI design.
 * Wire up to real API hooks with loading, error, empty states,
 * filter chips, write review form, and like interaction.
 *
 * Source: Stitch AI reviews/design.html export
 */
'use client';

import { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { HelmetHead } from '@/components/seo/HelmetHead';
import {
  useReviews,
  useReviewsStats,
  useSubmitReview,
} from '@/hooks/use-reviews';
import { StitchReviewsNew } from '@/components/stitch';
import type { ReviewsPageData, LoadingStatus } from '@/components/stitch/StitchReviewsNew';
import { WriteReviewForm } from './ReviewsPage-write-review-form';
import { ReviewsPagination } from './ReviewsPage-pagination';
import { reviewRecordToEntry } from './ReviewsPage-utils';
import { getGuestOrderToken } from '@/lib/guest-order-token';

export type { ReviewsPageData, LoadingStatus } from '@/components/stitch/StitchReviewsNew';

const LIKED_REVIEWS_STORAGE_KEY = 'aura_liked_reviews';

function readLikedReviewIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(LIKED_REVIEWS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0));
  } catch {
    return new Set();
  }
}

export function ReviewsPage() {
  const { t } = useTranslation('reviews');
  const [page, setPage] = useState(1);
  const [limit] = useState(12);
  const [showForm, setShowForm] = useState(false);

  const { data: stats } = useReviewsStats();
  const {
    data: reviewsData,
    isLoading: reviewsLoading,
    isError: reviewsError,
  } = useReviews(page, limit);
  const submitReview = useSubmitReview();

  const reviews = reviewsData?.data ?? [];
  const pagination = reviewsData?.pagination;
  const hasMore = pagination ? page < pagination.totalPages : false;

  const loadingState: LoadingStatus =
    reviewsLoading && reviews.length === 0
      ? 'loading'
      : reviewsError && reviews.length === 0
        ? 'error'
        : 'idle';

  const errorMessage: string | undefined =
    reviewsError && reviews.length === 0
      ? t('errorLoadMessage')
      : undefined;

  const [likedIds, setLikedIds] = useState<Set<string>>(() => readLikedReviewIds());
  const handleToggleLike = (reviewId: string) => {
    setLikedIds((prev) => {
      const next = new Set(prev);
      if (next.has(reviewId)) {
        next.delete(reviewId);
      } else {
        next.add(reviewId);
      }
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(LIKED_REVIEWS_STORAGE_KEY, JSON.stringify(Array.from(next)));
        }
      } catch {
        /* ignore storage errors */
      }
      return next;
    });
  };

  const reviewsPageData: ReviewsPageData = {
    aggregateRating: stats?.average_rating ?? 0,
    totalReviews: stats?.total_reviews ?? 0,
    reviews: reviews.map((record) => {
      const entry = reviewRecordToEntry(record);
      const isLiked = likedIds.has(entry.id);
      return {
        ...entry,
        liked: isLiked,
        likeCount: entry.likeCount + (isLiked ? 1 : 0),
      };
    }),
  };

  const handleSubmitReview = async (data: {
    customer_name: string;
    rating: number;
    comment: string;
    order_id?: string;
    customer_phone?: string;
  }) => {
    try {
      const orderToken = data.order_id ? getGuestOrderToken(data.order_id) : null;
      await submitReview.mutateAsync({
        ...(data.order_id ? { order_id: data.order_id } : {}),
        ...(orderToken ? { order_token: orderToken } : {}),
        ...(data.customer_phone ? { customer_phone: data.customer_phone } : {}),
        customer_name: data.customer_name,
        rating: data.rating,
        comment: data.comment || undefined,
      } as Parameters<typeof submitReview.mutateAsync>[0]);
      setShowForm(false);
    } catch {
      // Error is surfaced via submitReview.error
    }
  };

  const handlePageChange = useCallback((newPage: number) => {
    setPage(newPage);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: 'var(--aura-bg-page, #0A1A2E)',
        color: 'var(--aura-text-primary, #e8e8e8)',
      }}
    >
      <HelmetHead
        title={t('seoTitle')}
        description={t('seoDescription')}
        canonical="/reviews"
      />

      {showForm && (
        <div className="relative mx-auto max-w-[1200px] px-6 pt-24">
          <WriteReviewForm
            onSubmit={handleSubmitReview}
            onClose={() => setShowForm(false)}
            isSubmitting={submitReview.isPending}
            error={submitReview.error?.message ?? null}
          />
        </div>
      )}

      <StitchReviewsNew
        data={reviewsPageData}
        loadingState={loadingState}
        errorMessage={errorMessage}
        onWriteReview={() => setShowForm((prev) => !prev)}
        onToggleLike={handleToggleLike}
        onLoadMore={() => handlePageChange(page + 1)}
      />

      <ReviewsPagination
        page={page}
        totalPages={pagination?.totalPages ?? 0}
        hasMore={hasMore}
        onPageChange={handlePageChange}
      />
    </div>
  );
}

export default ReviewsPage;
