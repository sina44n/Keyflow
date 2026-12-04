"""
KEYFLOW Phase 6.1a — Public API Scoped Throttling & HTTP Caching Tests
======================================================================
Verifies:
1. Each public read endpoint declares an independent ScopedRateThrottle scope.
2. Exhausting one endpoint's quota returns 429 with Retry-After and never starves
   unrelated public endpoints or the global anon auth/write bucket.
3. Cache-Control & Vary headers never publicly cache personalized/user-specific
   or guest-specific payloads.
4. Authenticated and write endpoints preserve existing permissions & throttles.
"""

from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from rest_framework import status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.test import APIClient
from rest_framework.throttling import AnonRateThrottle, ScopedRateThrottle, UserRateThrottle

from accounts.views import ClerkSyncView, CurrentUserView, LoginView
from admin_api.public_views import PublicAnnouncementsView, PublicPlatformConfigView
from games.views import GameLikeToggleView, GamePlayRecordView, GameStatsView
from leaderboard.views import GlobalLeaderboardView
from quotes.models import Quote
from quotes.views import CurrentQuoteView, ForceRotateQuoteView

User = get_user_model()

TIGHT_THROTTLE_SETTINGS = {
    'DEFAULT_AUTHENTICATION_CLASSES': [
        'accounts.authentication.ClerkAuthentication',
        'knox.auth.TokenAuthentication',
    ],
    'DEFAULT_PERMISSION_CLASSES': [
        'rest_framework.permissions.IsAuthenticated',
    ],
    'DEFAULT_THROTTLE_CLASSES': [
        'rest_framework.throttling.AnonRateThrottle',
        'rest_framework.throttling.UserRateThrottle',
    ],
    'DEFAULT_THROTTLE_RATES': {
        'anon': '2/hour',
        'user': '100/hour',
        'public_platform_config': '2/hour',
        'public_announcements': '2/hour',
        'public_quotes': '2/hour',
        'public_games_stats': '2/hour',
        'public_leaderboard': '3/hour',
    },
}


class PublicApiThrottlingAndCachingTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.user = User.objects.create_user(
            username='throttle_user',
            email='throttle@example.com',
            password='Password123!',
        )
        Quote.objects.create(
            text='Steady cadence builds real velocity.',
            author='KEYFLOW',
            category='typing',
            language='en',
            is_active=True,
        )

    def tearDown(self):
        cache.clear()

    def test_01_public_endpoints_declare_isolated_scoped_throttles(self):
        expected = [
            (PublicPlatformConfigView, 'public_platform_config'),
            (PublicAnnouncementsView, 'public_announcements'),
            (CurrentQuoteView, 'public_quotes'),
            (GameStatsView, 'public_games_stats'),
            (GlobalLeaderboardView, 'public_leaderboard'),
        ]
        for view_cls, scope in expected:
            self.assertEqual(view_cls.permission_classes, [AllowAny])
            self.assertEqual(view_cls.throttle_classes, [ScopedRateThrottle])
            self.assertEqual(view_cls.throttle_scope, scope)

    def test_02_protected_and_write_views_keep_existing_permissions_and_default_throttles(self):
        for view_cls in (ForceRotateQuoteView, CurrentUserView, ClerkSyncView):
            self.assertIn(IsAuthenticated, view_cls.permission_classes)
            self.assertIsNone(getattr(view_cls, 'throttle_scope', None))

        for view_cls in (LoginView, GameLikeToggleView, GamePlayRecordView):
            self.assertIsNone(getattr(view_cls, 'throttle_scope', None))

        self.assertEqual(CurrentUserView().get_throttles().__class__, list)
        res_me = self.client.get('/api/auth/me/')
        res_sync = self.client.post('/api/auth/clerk-sync/', {})
        res_rotate = self.client.post('/api/quotes/rotate/', {})
        self.assertEqual(res_me.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(res_sync.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(res_rotate.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_03_exhausting_one_public_endpoint_does_not_exhaust_unrelated_endpoints(self):
        cache.clear()
        tight_rates = TIGHT_THROTTLE_SETTINGS['DEFAULT_THROTTLE_RATES']
        with (
            patch.dict(ScopedRateThrottle.THROTTLE_RATES, tight_rates, clear=False),
            patch.dict(AnonRateThrottle.THROTTLE_RATES, tight_rates, clear=False),
            patch.object(LoginView, 'throttle_classes', [AnonRateThrottle, UserRateThrottle]),
        ):
            # Exhaust /api/platform/config/ (limit: 2/hour)
            self.assertEqual(self.client.get('/api/platform/config/').status_code, 200)
            self.assertEqual(self.client.get('/api/platform/config/').status_code, 200)
            throttled = self.client.get('/api/platform/config/')
            self.assertEqual(throttled.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
            self.assertIsNotNone(throttled.headers.get('Retry-After'))

            # Unrelated public endpoints must still have their own full independent quotas
            self.assertEqual(self.client.get('/api/announcements/active/').status_code, 200)
            self.assertEqual(self.client.get('/api/quotes/current/?lang=en').status_code, 200)
            self.assertEqual(self.client.get('/api/games/stats/?guest_id=g_iso').status_code, 200)
            self.assertEqual(self.client.get('/api/leaderboard/?duration=15').status_code, 200)

            # Global 'anon' bucket must also remain untouched
            res_login = self.client.post('/api/auth/login/', {'email': 'nobody@example.com', 'password': 'bad'})
            self.assertNotEqual(res_login.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    def test_04_each_public_endpoint_enforces_its_own_quota_with_retry_after(self):
        checks = [
            ('/api/announcements/active/', 2),
            ('/api/quotes/current/?lang=en', 2),
            ('/api/games/stats/?guest_id=g_test', 2),
            ('/api/leaderboard/?duration=15', 3),
        ]
        tight_rates = TIGHT_THROTTLE_SETTINGS['DEFAULT_THROTTLE_RATES']
        with patch.dict(ScopedRateThrottle.THROTTLE_RATES, tight_rates, clear=False):
            for url, limit in checks:
                cache.clear()
                for _ in range(limit):
                    self.assertEqual(self.client.get(url).status_code, 200, f'Expected 200 before throttle on {url}')
                blocked = self.client.get(url)
                self.assertEqual(blocked.status_code, status.HTTP_429_TOO_MANY_REQUESTS, f'Expected 429 on {url}')
                self.assertIsNotNone(blocked.headers.get('Retry-After'), f'Expected Retry-After header on {url}')

    def test_05_default_throttle_classes_preserve_anon_and_user_protection(self):
        from django.conf import settings
        rates = settings.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']
        self.assertEqual(rates['anon'], '100/hour')
        self.assertEqual(rates['user'], '1000/hour')
        self.assertEqual(rates['public_platform_config'], '300/hour')
        self.assertEqual(rates['public_announcements'], '300/hour')
        self.assertEqual(rates['public_quotes'], '300/hour')
        self.assertEqual(rates['public_games_stats'], '300/hour')
        self.assertEqual(rates['public_leaderboard'], '600/hour')
        # Verify an anon write route enforces AnonRateThrottle independently of public scopes
        tight_rates = TIGHT_THROTTLE_SETTINGS['DEFAULT_THROTTLE_RATES']
        with (
            patch.dict(AnonRateThrottle.THROTTLE_RATES, tight_rates, clear=False),
            patch.object(LoginView, 'throttle_classes', [AnonRateThrottle, UserRateThrottle]),
        ):
            cache.clear()
            self.client.post('/api/auth/login/', {'email': 'a@b.com', 'password': 'bad'})
            self.client.post('/api/auth/login/', {'email': 'a@b.com', 'password': 'bad'})
            blocked_login = self.client.post('/api/auth/login/', {'email': 'a@b.com', 'password': 'bad'})
            self.assertEqual(blocked_login.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    def test_06_http_cache_control_and_vary_safety(self):
        # 1. Global public config -> public short cache
        res_cfg = self.client.get('/api/platform/config/')
        self.assertEqual(res_cfg.status_code, 200)
        self.assertIn('public', res_cfg.headers.get('Cache-Control', ''))
        self.assertIn('max-age=30', res_cfg.headers.get('Cache-Control', ''))

        # 2. Announcements -> audience-sensitive, never publicly cached
        res_ann = self.client.get('/api/announcements/active/')
        self.assertIn('no-store', res_ann.headers.get('Cache-Control', ''))
        self.assertIn('private', res_ann.headers.get('Cache-Control', ''))
        self.assertIn('Authorization', res_ann.headers.get('Vary', ''))

        # 3. Quotes -> personalized when auth, random anon -> never publicly cached
        res_quote_anon = self.client.get('/api/quotes/current/?lang=en')
        self.assertIn('no-store', res_quote_anon.headers.get('Cache-Control', ''))
        self.assertIn('Authorization', res_quote_anon.headers.get('Vary', ''))

        # 4. Games stats -> guest_id/user specific hasLiked -> never publicly cached
        res_games = self.client.get('/api/games/stats/?guest_id=g1')
        self.assertIn('no-store', res_games.headers.get('Cache-Control', ''))
        self.assertIn('Authorization', res_games.headers.get('Vary', ''))
        self.assertIn('X-Guest-ID', res_games.headers.get('Vary', ''))

        # 5. Leaderboard -> public short cache ONLY when anonymous without Authorization
        res_lb_anon = self.client.get('/api/leaderboard/?duration=15')
        self.assertIn('public', res_lb_anon.headers.get('Cache-Control', ''))
        self.assertIn('max-age=15', res_lb_anon.headers.get('Cache-Control', ''))
        self.assertIn('Authorization', res_lb_anon.headers.get('Vary', ''))

        # Authenticated leaderboard includes my_rank -> must never be publicly cached
        self.client.force_authenticate(user=self.user)
        res_lb_auth = self.client.get('/api/leaderboard/?duration=15')
        self.assertIn('no-store', res_lb_auth.headers.get('Cache-Control', ''))
        self.assertIn('private', res_lb_auth.headers.get('Cache-Control', ''))
        self.assertIn('Authorization', res_lb_auth.headers.get('Vary', ''))
