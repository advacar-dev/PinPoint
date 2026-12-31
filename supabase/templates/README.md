# Supabase auth email templates

Reviewed copies of the production email bodies. Supabase does not read these files: production uses whatever is saved in the dashboard (PinPoint-Prod → Authentication → Emails), and local stacks send Supabase's default emails.

| File                | Dashboard template | Subject                       | Sent when                                                    |
| ------------------- | ------------------ | ----------------------------- | ------------------------------------------------------------ |
| `confirmation.html` | Confirm sign up    | PinPoint: Confirm Your Signup | Someone signs up with a new address                          |
| `magic-link.html`   | Magic link or OTP  | Your Magic Link               | Someone signs up with an address that already has an account |
| `recovery.html`     | Reset password     | Reset Your Password           | Someone asks to reset their password                         |

## Changing one

1. Edit the file here and merge it.
2. Paste the whole file over the body in the dashboard and save. No deploy is needed.

## The link

Each link is `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=…`, which goes straight to `/auth/callback` and works in any browser. Do not switch back to `{{ .ConfirmationURL }}`: that link only finishes in the browser that asked for the email.

- `{{ .RedirectTo }}` must already contain a `?`, because the template appends with `&`. `authCallbackUrl` in `src/app/(auth)/actions.ts` always adds `?next=…`.
- `type` is `email` for the first two templates and `recovery` for password resets.
- Links expire after the dashboard's "Email OTP expiration", currently 1 hour. If that setting changes, update the wording in `confirmation.html` and `recovery.html`.
