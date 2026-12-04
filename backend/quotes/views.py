"""
Quotes App — Views
==================
Endpoints for personalized quotes and public quotes.
"""

from django.utils.cache import patch_cache_control, patch_vary_headers
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.throttling import ScopedRateThrottle
from rest_framework import status

from .services import get_or_rotate_user_quote, get_public_quote


class CurrentQuoteView(APIView):
    """
    GET /api/quotes/current/
    Returns the current active quote.
    - If authenticated: returns the user's personalized 12-hour rotating quote.
    - If anonymous: returns an active public quote without creating a fake account.
    """
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'public_quotes'

    def get(self, request):
        if request.user and request.user.is_authenticated:
            data = get_or_rotate_user_quote(request.user)
        else:
            data = get_public_quote()
        response = Response(data, status=status.HTTP_200_OK)
        patch_cache_control(response, private=True, no_store=True)
        patch_vary_headers(response, ('Authorization',))
        return response


class ForceRotateQuoteView(APIView):
    """
    POST /api/quotes/rotate/
    For testing: forces rotation of the authenticated user's quote.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        # Force expiration of current assignment
        from .models import UserQuoteAssignment
        from datetime import timedelta
        from django.utils import timezone

        assignment = UserQuoteAssignment.objects.filter(user=request.user).first()
        if assignment:
            assignment.assigned_at = timezone.now() - timedelta(hours=13)
            assignment.save(update_fields=['assigned_at'])

        data = get_or_rotate_user_quote(request.user)
        return Response(data, status=status.HTTP_200_OK)
