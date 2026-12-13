import * as jose from 'jose';

function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email.trim()) && email.trim().length <= 254;
}

export function isAllowedRedirectUrl(rawUrl, requestOrigin = '') {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))) {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (requestOrigin) {
      try {
        if (parsed.origin === new URL(requestOrigin).origin) return true;
      } catch (e) {}
    }
    return (
      host === 'certifyied.com' ||
      host.endsWith('.certifyied.com') ||
      host === 'reviewmanager.in' ||
      host.endsWith('.reviewmanager.in') ||
      host === 'bloggfeature.certifyied.workers.dev' ||
      host === 'localhost' ||
      host === '127.0.0.1'
    );
  } catch (e) {
    return false;
  }
}

async function verifyTurnstileToken(env, token, remoteIp) {
  if (!env.TURNSTILE_SECRET_KEY) return { success: true, skipped: true };
  if (!token || typeof token !== 'string') {
    return { success: false, error: 'Human verification is required. Please wait a moment and try again.' };
  }
  try {
    const formData = new URLSearchParams();
    formData.append('secret', env.TURNSTILE_SECRET_KEY);
    formData.append('response', token.trim());
    if (remoteIp) formData.append('remoteip', remoteIp);

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData.toString(),
    });
    const data = await res.json();
    if (!data.success) {
      return { success: false, error: 'Human verification failed. Please complete the check and try again.' };
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: 'Unable to verify human challenge. Please try again.' };
  }
}

// Helper for JWT signing and verification using Web Crypto API via 'jose'
export async function signJWT(env, payload) {
  const secretStr = env.JWT_SECRET || 'fallback-secret-for-dev-only';
  const secret = new TextEncoder().encode(secretStr);
  return await new jose.SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('30d')
    .sign(secret);
}

export async function verifyJWT(env, token) {
  if (!token || typeof token !== 'string') return null;
  const cleanToken = token.trim();
  const secretStr = env.JWT_SECRET || 'fallback-secret-for-dev-only';

  try {
    const secret = new TextEncoder().encode(secretStr);
    const { payload } = await jose.jwtVerify(cleanToken, secret, {
      algorithms: ['HS256']
    });
    return payload;
  } catch (e) {
    return null;
  }
}

// Helpers for short-lived Magic Tokens (15 minutes)
export async function signMagicToken(env, payload) {
  const secret = new TextEncoder().encode(env.JWT_SECRET || 'fallback-secret-for-dev-only');
  return await new jose.SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('15m')
    .sign(secret);
}

export async function verifyMagicToken(env, token) {
  try {
    const secret = new TextEncoder().encode(env.JWT_SECRET || 'fallback-secret-for-dev-only');
    const { payload } = await jose.jwtVerify(token, secret);
    return payload;
  } catch (e) {
    return null;
  }
}

// Email delivery via Resend API (OTP Fallback)
export async function sendOTPEmail(env, email, otp) {
  const apiKey = env.RESEND_API_KEY;

  if (!apiKey) {
    console.warn('⚠️  RESEND_API_KEY not set.');
    console.warn(`🔑 DEV FALLBACK — OTP for ${email}: ${otp}`);
    return;
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      from: 'Review Manager Portal <no-reply@send.certifyied.com>',
      to: [email],
      subject: 'Your Review Manager Login OTP',
      html: `<div style="font-family:sans-serif;background:#0b0f19;color:#f9fafb;padding:40px;border-radius:12px;max-width:500px;margin:auto;border:1px solid #1f2937;">
  <div style="text-align:center;margin-bottom:20px;">
    <img src="https://www.reviewmanager.in/image.png" alt="Review Manager Logo" style="height:48px;width:auto;display:block;margin:0 auto;" />
  </div>
  <h2 style="color:#6366f1;font-weight:700;margin-bottom:20px;text-align:center;">Portal Access</h2>
  <p style="color:#9ca3af;font-size:14px;line-height:1.6;text-align:center;">A login request was made. Use the OTP below to authenticate:</p>
  <div style="font-size:36px;font-weight:800;color:#10b981;letter-spacing:6px;text-align:center;margin:30px 0;background:#161e2e;padding:20px;border-radius:8px;border:1px solid #1f2937;">${escapeHtml(otp)}</div>
  <p style="color:#9ca3af;font-size:12px;text-align:center;">Valid for 10 minutes. If you did not request this, please ignore this email.</p>
</div>`,
      text: `Your Review Manager login OTP is: ${otp}\n\nValid for 10 minutes.`,
    }),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => '');
    console.warn(`[OTP EMAIL] Resend failed (${res.status}): ${err}`);
    console.warn(`🔑 DEV FALLBACK — OTP for ${email}: ${otp}`);
    if (res.status >= 500) return; 
    throw new Error(`Email delivery failed: ${res.status} ${err}`);
  }
}

// Magic Link Email Delivery
export async function sendMagicLinkEmail(env, email, magicLink, portalInfo = {}) {
  const apiKey = env.RESEND_API_KEY;
  const isAutodialer = portalInfo.isAutodialer || magicLink.includes('autodailer') || magicLink.includes('autodialer');
  const isInvite = portalInfo.isInvite || false;
  
  const fromName = isAutodialer ? 'Certifyied Autodialer' : 'Review Manager Portal';
  const subject = isInvite 
    ? 'You are invited to Certifyied Autodialer — Log in now'
    : (isAutodialer ? 'Log in to your Certifyied Autodialer' : 'Log in to your Review Manager Portal');
  const portalTitle = isAutodialer ? 'Certifyied Autodialer Portal' : 'Portal Access';
  const buttonText = isInvite ? 'Accept Invite & Open Autodialer' : (isAutodialer ? 'Log In to Autodialer' : 'Log In to Dashboard');

  if (!apiKey) {
    console.warn('⚠️  RESEND_API_KEY not set.');
    console.warn(`🔑 DEV FALLBACK — Magic Link for ${email}: ${magicLink}`);
    return { success: false, error: 'RESEND_API_KEY not configured on server' };
  }

  const safeMagicLink = escapeHtml(magicLink);
  const emailPayload = {
    to: [email],
    subject,
    html: `<div style="font-family:sans-serif;background:#ffffff;color:#0f172a;padding:40px;border-radius:12px;max-width:500px;margin:auto;border:1px solid #e2e8f0;box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1);">
  <div style="text-align:center;margin-bottom:20px;">
    <img src="https://certifyied.com/certifyied_logo.png" alt="Certifyied Logo" style="height:48px;width:auto;display:block;margin:0 auto;" />
  </div>
  <h2 style="color:#0071e3;font-weight:700;margin-bottom:20px;text-align:center;">${escapeHtml(portalTitle)}</h2>
  <p style="color:#475569;font-size:14px;line-height:1.6;text-align:center;">
    ${isInvite 
      ? `You have been registered as an authorized member for the Certifyied Autodialer platform. Click below to access your workstation instantly:` 
      : `Click the button below to log in to your account instantly. No password required:`}
  </p>
  <div style="text-align:center;margin:30px 0;">
    <a href="${safeMagicLink}" style="display:inline-block;background:#0071e3;color:#ffffff;padding:12px 24px;border-radius:8px;font-weight:600;text-decoration:none;font-size:15px;box-shadow:0 2px 4px rgba(0,113,227,0.2);">${escapeHtml(buttonText)}</a>
  </div>
  <p style="color:#94a3b8;font-size:12px;line-height:1.4;word-break:break-all;">Or copy and paste this link in your browser:<br/><a href="${safeMagicLink}" style="color:#0071e3;">${safeMagicLink}</a></p>
  <hr style="border:0;border-top:1px solid #e2e8f0;margin:20px 0;"/>
  <p style="color:#94a3b8;font-size:11px;text-align:center;">This link is valid for 15 minutes. If you did not request this, you can safely ignore this email.</p>
</div>`,
    text: `Click the link below to access your Certifyied Autodialer dashboard:\n\n${magicLink}\n\nValid for 15 minutes.`,
  };

  let res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      from: `${fromName} <no-reply@send.certifyied.com>`,
      ...emailPayload,
    }),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => '');
    console.warn(`[MAGIC LINK EMAIL] Primary Resend failed (${res.status}): ${err}`);

    // If domain verification failed or rejected, retry with onboarding@resend.dev
    if (res.status === 403 || res.status === 422 || res.status === 400) {
      console.warn(`[MAGIC LINK EMAIL] Attempting fallback to onboarding@resend.dev...`);
      try {
        const fallbackRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            from: `${fromName} <onboarding@resend.dev>`,
            ...emailPayload,
          }),
        });

        if (fallbackRes.ok) {
          const fbJson = await fallbackRes.json().catch(() => ({}));
          console.log(`[MAGIC LINK EMAIL] Fallback delivered via onboarding@resend.dev:`, fbJson);
          return { success: true, id: fbJson?.id, provider: 'resend_fallback' };
        } else {
          const fbErr = await fallbackRes.text().catch(() => '');
          console.warn(`[MAGIC LINK EMAIL] Fallback Resend failed (${fallbackRes.status}): ${fbErr}`);
          throw new Error(`Email delivery failed: ${err} | Fallback: ${fbErr}`);
        }
      } catch (fbCatch) {
        throw new Error(`Email delivery failed: ${err} | Fallback catch: ${fbCatch.message}`);
      }
    }

    throw new Error(`Email delivery failed (${res.status}): ${err}`);
  }

  const json = await res.json().catch(() => ({}));
  return { success: true, id: json?.id, provider: 'resend' };
}

// Router handler for auth endpoints
export async function handleAuthRequest(request, env, ctx, path, method, supabaseAdmin, corsHeaders, logAction) {
  const cleanPath = path.startsWith('/adminApiBlog') ? path.replace('/adminApiBlog', '') : path;

  // GET Turnstile Public Config
  if ((cleanPath === '/auth/turnstile-config' || path === '/adminApiBlog/auth/turnstile-config') && method === 'GET') {
    const enabled = Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
    return new Response(JSON.stringify({
      enabled,
      siteKey: enabled ? env.TURNSTILE_SITE_KEY : null,
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // POST Send Magic Link
  if ((cleanPath === '/auth/send-magic-link' || path === '/adminApiBlog/auth/send-magic-link') && method === 'POST') {
    try {
      const body = await request.json();
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const redirectUrl = typeof body?.redirectUrl === 'string' ? body.redirectUrl.trim() : '';
      const portalType = typeof body?.portalType === 'string' ? body.portalType.trim() : '';
      const turnstileToken = body?.turnstileToken || body?.['cf-turnstile-response'] || '';

      if (!email || !redirectUrl) {
        return new Response(JSON.stringify({ error: "Email and redirectUrl are required." }), { 
          status: 400, 
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const turnstileRes = await verifyTurnstileToken(env, turnstileToken, request.headers.get('CF-Connecting-IP') || '');
      if (!turnstileRes.success) {
        await logAction(supabaseAdmin, email, 'magic_link_turnstile_failed', { email }, request.headers.get('CF-Connecting-IP') || '');
        return new Response(JSON.stringify({ error: turnstileRes.error }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      if (!isValidEmail(email)) {
        return new Response(JSON.stringify({ error: "Invalid email format." }), { 
          status: 400, 
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      if (!isAllowedRedirectUrl(redirectUrl, request.url)) {
        await logAction(supabaseAdmin, email, 'magic_link_blocked_redirect', { email, redirectUrl }, request.headers.get('CF-Connecting-IP') || '');
        return new Response(JSON.stringify({ error: "Untrusted redirectUrl." }), { 
          status: 400, 
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const isClientReviewsPortal = portalType === 'client_reviews' || redirectUrl.includes('clientReview');
      const isReviewsAdminPortal = portalType === 'admin_reviews' || redirectUrl.includes('reviewdash') || redirectUrl.includes('reviews.');
      const isAutodialerPortal = portalType === 'sales' || portalType === 'autodialer' || redirectUrl.includes('autodailer') || redirectUrl.includes('autodialer');
      
      let isAuthorized = false;
      let role = 'client';
      let projectId = null;
      let clientId = null;

      if (isAutodialerPortal) {
        // --- AUTODIALER / SALES PORTAL LOGIN ---
        try {
          const { data: adminUser } = await supabaseAdmin
            .from('admins')
            .select('role, project_id')
            .eq('email', email.toLowerCase())
            .maybeSingle();

          if (adminUser && (adminUser.role === 'sales' || adminUser.role === 'admin' || adminUser.role === 'global')) {
            isAuthorized = true;
            role = adminUser.role;
            projectId = adminUser.project_id;
          }
        } catch (e) {
          console.error("Admins lookup failed for autodialer:", e.message);
        }

        if (!isAuthorized) {
          try {
            const { fallbackStore } = await import('./autodialer/index.js');
            const fallbackMember = fallbackStore?.salesTeam?.find(m => m.email.toLowerCase() === email.toLowerCase());
            if (fallbackMember) {
              isAuthorized = true;
              role = fallbackMember.role;
            }
          } catch (e) {}
        }

        if (!isAuthorized && (email.toLowerCase() === (env.ADMIN_EMAIL || '').toLowerCase() || email.toLowerCase().endsWith('@certifyied.com'))) {
          isAuthorized = true;
          role = email.toLowerCase() === (env.ADMIN_EMAIL || '').toLowerCase() ? 'admin' : 'sales';
        }
      } else if (isClientReviewsPortal || isReviewsAdminPortal) {
        // --- 1 & 2. REVIEWS PORTAL LOGINS (CLIENT OR ADMIN) ---
        // A. Check if global admin email first
        if (env.ADMIN_EMAIL && email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase()) {
          isAuthorized = true;
          role = 'admin';
        }

        // B. Check admins table
        if (!isAuthorized) {
          try {
            const { data: adminUser } = await supabaseAdmin
              .from('admins')
              .select('role, project_id')
              .eq('email', email.toLowerCase())
              .maybeSingle();

            if (adminUser) {
              isAuthorized = true;
              if (adminUser.role === 'admin' || adminUser.role === 'global') {
                role = adminUser.role;
              } else {
                role = 'client';
              }
              projectId = adminUser.project_id;
            }
          } catch (e) {
            console.error("Admins lookup failed:", e.message);
          }
        }

        // C. Check review_clients
        try {
          const { data: clientUsers } = await supabaseAdmin
            .from('review_clients')
            .select('id, project_id')
            .eq('email', email.toLowerCase());

          if (clientUsers && clientUsers.length > 0) {
            isAuthorized = true;
            // Unless the user is explicitly a global/super admin, their role for Review Manager is client
            if (role !== 'admin' && role !== 'global') {
              role = 'client';
            }
            clientId = clientUsers[0].id;
            if (!projectId) projectId = clientUsers[0].project_id;
          }
        } catch (e) {
          console.error("review_clients lookup failed:", e.message);
        }
      } else {
        // --- 3. BLOG ADMIN PORTAL LOGIN ---
        // Allow admins (admin, global, blogger) and project-level clients (blogger / client)
        
        // 1. Check if admin in admins table
        try {
          const { data: adminUser } = await supabaseAdmin
            .from('admins')
            .select('role, project_id')
            .eq('email', email.toLowerCase())
            .maybeSingle();

          if (adminUser && adminUser.role !== 'client') {
            isAuthorized = true;
            role = adminUser.role || 'blogger';
            projectId = adminUser.project_id;
          }
        } catch (e) {
          console.error("Admins lookup failed for Blog Admin:", e.message);
        }

        // 2. Check if global email fallback
        if (!isAuthorized && email.toLowerCase() === (env.ADMIN_EMAIL || '').toLowerCase()) {
          isAuthorized = true;
          role = 'admin';
        }

        // 3. Check if email is in the new blog_clients table for blog management login
        if (!isAuthorized) {
          try {
            const { data: blogClientUser } = await supabaseAdmin
              .from('blog_clients')
              .select('id, project_id')
              .eq('email', email.toLowerCase())
              .limit(1)
              .maybeSingle();

            if (blogClientUser) {
              isAuthorized = true;
              role = 'blogger';
              projectId = blogClientUser.project_id;
              clientId = blogClientUser.id;
            }
          } catch (e) {
            console.error("blog_clients lookup failed:", e.message);
          }
        }
      }

      // 4. Fallback ONLY for official @certifyied.com staff emails
      if (!isAuthorized && (email.toLowerCase().endsWith('@certifyied.com') || email.toLowerCase() === (env.ADMIN_EMAIL || '').toLowerCase())) {
        isAuthorized = true;
        role = 'admin';
      }

      if (!isAuthorized) {
        await logAction(supabaseAdmin, email, 'magic_link_failed_unauthorized', { email, redirectUrl }, request.headers.get('CF-Connecting-IP') || '');
        return new Response(JSON.stringify({ error: "Unauthorized email address. Make sure your email is registered as an active client or admin." }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Generate verification token (15 mins)
      const magicToken = await signMagicToken(env, { 
        email: email.toLowerCase(), 
        role, 
        projectId, 
        clientId,
        isClientPortal: role === 'client'
      });

      const parsedRedirect = new URL(redirectUrl);
      parsedRedirect.searchParams.set('magic_token', magicToken);
      const magicLink = parsedRedirect.toString();
      await logAction(supabaseAdmin, email, 'magic_link_requested', { email, redirectUrl }, request.headers.get('CF-Connecting-IP') || '');

      let emailDelivery = { success: false, error: null };
      try {
        const sendRes = await sendMagicLinkEmail(env, email, magicLink, { isAutodialer: isAutodialerPortal });
        emailDelivery.success = true;
        emailDelivery.id = sendRes?.id;
        emailDelivery.provider = sendRes?.provider;
      } catch (emailErr) {
        console.error('[MagicLink] Email delivery failed:', emailErr.message);
        emailDelivery.error = emailErr.message;
      }

      return new Response(JSON.stringify({ 
        success: true, 
        message: emailDelivery.success
          ? "Magic link sent successfully. Please check your email inbox."
          : `Magic link generated, but email delivery issue: ${emailDelivery.error}`,
        emailSent: emailDelivery.success,
        emailDelivery,
        devMagicLink: !env.RESEND_API_KEY ? magicLink : undefined
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
    }
  }

  // POST Verify Magic Link
  if ((cleanPath === '/auth/verify-magic-link' || path === '/adminApiBlog/auth/verify-magic-link') && method === 'POST') {
    try {
      const { token } = await request.json();
      if (!token) {
        return new Response(JSON.stringify({ error: "Token is required." }), { status: 400, headers: corsHeaders });
      }

      const payload = await verifyMagicToken(env, token);
      if (!payload) {
        return new Response(JSON.stringify({ error: "Invalid or expired login link." }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Generate long-lived final session token (24h)
      const sessionToken = await signJWT(env, { 
        email: payload.email, 
        role: payload.role, 
        projectId: payload.projectId, 
        clientId: payload.clientId 
      });

      await logAction(supabaseAdmin, payload.email, 'login_success_magic_link', { email: payload.email, role: payload.role }, request.headers.get('CF-Connecting-IP') || '');

      return new Response(JSON.stringify({ token: sessionToken }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
    }
  }

  // POST Send OTP (LEGACY FALLBACK)
  if ((cleanPath === '/auth/send-otp' || path === '/adminApiBlog/auth/send-otp') && method === 'POST') {
    try {
      const body = await request.json();
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const turnstileToken = body?.turnstileToken || body?.['cf-turnstile-response'] || '';
      if (!email || !isValidEmail(email)) {
        return new Response(JSON.stringify({ error: "Valid email is required." }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      const turnstileRes = await verifyTurnstileToken(env, turnstileToken, request.headers.get('CF-Connecting-IP') || '');
      if (!turnstileRes.success) {
        return new Response(JSON.stringify({ error: turnstileRes.error }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      let isAuthorized = false;

      try {
        const { data: adminUser } = await supabaseAdmin
          .from('admins')
          .select('email')
          .eq('email', email.toLowerCase())
          .maybeSingle();

        if (adminUser && adminUser.email) {
          isAuthorized = true;
        }
      } catch (e) {}

      if (!isAuthorized && email.toLowerCase() === (env.ADMIN_EMAIL || '').toLowerCase()) {
        isAuthorized = true;
      }

      if (!isAuthorized) {
        try {
          const { data: blogClientUser } = await supabaseAdmin
            .from('blog_clients')
            .select('email')
            .eq('email', email.toLowerCase())
            .limit(1)
            .maybeSingle();

          if (blogClientUser && blogClientUser.email) {
            isAuthorized = true;
          }
        } catch (e) {}
      }



      if (!isAuthorized) {
        return new Response(JSON.stringify({ error: "Unauthorized email address." }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const arr = new Uint32Array(1);
      crypto.getRandomValues(arr);
      const otp = (100000 + (arr[0] % 900000)).toString();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

      await supabaseAdmin
        .from('auth_otps')
        .upsert({ email: email.toLowerCase(), otp, expires_at: expiresAt.toISOString() }, { onConflict: 'email' });

      try {
        await sendOTPEmail(env, email, otp);
      } catch (emailErr) {}

      return new Response(JSON.stringify({ success: true, message: "OTP sent successfully." }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
    }
  }

  // POST Verify OTP (LEGACY FALLBACK)
  if ((cleanPath === '/auth/verify-otp' || path === '/adminApiBlog/auth/verify-otp') && method === 'POST') {
    try {
      const { email, otp } = await request.json();
      if (!email || !otp) {
        return new Response(JSON.stringify({ error: "Email and OTP are required." }), { status: 400, headers: corsHeaders });
      }

      const { data, error } = await supabaseAdmin
        .from('auth_otps')
        .select('otp, expires_at')
        .eq('email', email.toLowerCase())
        .maybeSingle();

      if (error || !data || data.otp !== otp || new Date() > new Date(data.expires_at)) {
        return new Response(JSON.stringify({ error: "Incorrect or expired OTP." }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      let role = 'client';
      let projectId = null;
      let clientId = null;

      try {
        const { data: adminUser } = await supabaseAdmin
          .from('admins')
          .select('role, project_id')
          .eq('email', email.toLowerCase())
          .maybeSingle();

        if (adminUser) {
          role = adminUser.role || 'blogger';
          projectId = adminUser.project_id;
          if (role === 'client') {
            const { data: clientUser } = await supabaseAdmin
              .from('review_clients')
              .select('id')
              .eq('email', email.toLowerCase())
              .maybeSingle();
            if (clientUser) clientId = clientUser.id;
          }
        } else if (email.toLowerCase() === (env.ADMIN_EMAIL || '').toLowerCase()) {
          role = 'admin';
        } else {
          const { data: blogClientUser } = await supabaseAdmin
            .from('blog_clients')
            .select('id, project_id')
            .eq('email', email.toLowerCase())
            .limit(1)
            .maybeSingle();
          if (blogClientUser) {
            role = 'blogger';
            projectId = blogClientUser.project_id;
            clientId = blogClientUser.id;
          }
        }
      } catch (e) {}

      const token = await signJWT(env, { email: email.toLowerCase(), role, projectId, clientId });
      await supabaseAdmin.from('auth_otps').delete().eq('email', email.toLowerCase());

      return new Response(JSON.stringify({ token }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
    }
  }

  return null;
}
