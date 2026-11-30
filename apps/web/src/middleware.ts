import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh session on every request — fail open if auth service is unreachable
  let user = null;
  try {
    const { data } = await supabase.auth.getUser();
    user = data.user;
  } catch {
    // Auth service unreachable — let the request pass through.
    // Protected pages will re-check auth server-side and redirect if needed.
    return supabaseResponse;
  }

  const { pathname } = request.nextUrl;

  // Auth routes: /login, /signup
  const isAuthRoute = pathname.startsWith('/login') || pathname.startsWith('/signup');

  // Protected routes: anything under /w/*, /dashboard, or the OAuth
  // consent screen (which needs a signed-in user to pick a workspace to
  // grant access to).
  const isProtectedRoute =
    pathname.startsWith('/w/') || pathname.startsWith('/dashboard') || pathname.startsWith('/oauth/authorize');

  // 1. Unauthenticated users trying to access protected routes → send to
  //    /login, preserving the full path+query as `next` so signIn() can
  //    send them back to (e.g.) the OAuth consent screen instead of
  //    always landing on /dashboard.
  if (!user && isProtectedRoute) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = `?next=${encodeURIComponent(pathname + request.nextUrl.search)}`;
    return NextResponse.redirect(url);
  }

  // 2. Authenticated users on auth pages (/login, /signup) → send to /dashboard
  //    which will then redirect to their workspace
  if (user && isAuthRoute) {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    return NextResponse.redirect(url);
  }

  // 3. Everything else (including '/' landing page) — let it pass through
  return supabaseResponse;
}

export const config = {
  matcher: [
    // Skips: Next internals, static assets, and bearer-token APIs (MCP, OAuth,
    // Command Center) that never use the Supabase session cookie — so they
    // don't pay for a Supabase Auth round trip on every request.
    '/((?!_next/static|_next/image|favicon.ico|\\.well-known|api/mcp|api/oauth|api/command|api/cron|api/csp-report|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?|css|js|map|txt|xml)$).*)',
  ],
};
