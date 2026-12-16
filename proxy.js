import { createServerClient } from '@supabase/ssr'
import { NextResponse } from 'next/server'

const protectedRoutes = ['/dashboard', '/survey', '/profile', '/offers', '/complete-profile', '/update-password']
const authRoutes = ['/login', '/register']

export async function proxy(request) {
  const { pathname } = request.nextUrl

  const isProtected = protectedRoutes.some(r => pathname === r || pathname.startsWith(r + '/'))
  const isAuthRoute = authRoutes.some(r => pathname === r)
  const isStudio = pathname === '/studio' || pathname.startsWith('/studio/')

  // Fast path: skip auth entirely for public routes (homepage, blog posts,
  // survey-results, etc.) so they can be served as edge-cached static HTML.
  // The homepage's logged-in -> /dashboard redirect is handled client-side
  // by <HomeRedirect /> so that / never reads cookies on the server.
  if (!isProtected && !isAuthRoute && !isStudio) {
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // Redirects must carry any cookies Supabase set during this request (e.g. a
  // refreshed token), otherwise the browser keeps the old, rotated-out session.
  const redirectTo = (path) => {
    const response = NextResponse.redirect(new URL(path, request.url))
    supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie))
    return response
  }

  // Protected routes and /studio: validate with Supabase server (security critical, must use getUser)
  // Auth routes: read session from cookie first — no network call for logged-out visitors.
  let user = null
  if (isProtected || isStudio) {
    const { data } = await supabase.auth.getUser()
    user = data.user
  } else {
    const { data } = await supabase.auth.getSession()
    if (data.session?.user) {
      // The cookie claims a session, but it may be stale (signed out on another
      // device, account removed, token revoked). Confirm it with Supabase before
      // bouncing to /dashboard — trusting the cookie alone made /login and
      // /dashboard redirect to each other forever on devices with an old session.
      const { data: verified } = await supabase.auth.getUser()
      user = verified.user
    }
  }

  if (isProtected && !user) {
    return redirectTo('/login')
  }

  if (isAuthRoute && user) {
    return redirectTo('/dashboard')
  }

  if (isStudio) {
    if (!user) {
      return redirectTo('/login')
    }
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    if (profile?.role !== 'admin') {
      return redirectTo('/dashboard?error=unauthorized')
    }
  }

  // /complete-profile: redirect away if profile already complete
  if (user && pathname.startsWith('/complete-profile')) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('year_groups')
      .eq('id', user.id)
      .single()
    if (profile?.year_groups?.length > 0) {
      return redirectTo('/dashboard')
    }
  }

  return supabaseResponse
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon\\.ico).*)'],
}
