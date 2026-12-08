import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  authClient: null as {
    auth: Record<string, ReturnType<typeof vi.fn>>;
  } | null,
  replace: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }),
}));

vi.mock("./coordinator/auth-client", () => ({
  getSupabaseAuthClient: () => mocks.authClient,
}));

vi.mock("@paypal/react-paypal-js", async () => {
  const React = await import("react");
  return {
    PayPalScriptProvider: ({ children }: { children: React.ReactNode }) =>
      React.createElement(React.Fragment, null, children),
    PayPalButtons: ({
      createOrder,
    }: {
      createOrder: () => Promise<string>;
    }) =>
      React.createElement(
        "button",
        { type: "button", onClick: () => void createOrder() },
        "Open PayPal checkout"
      ),
  };
});

import LoginPage from "./login/page";
import RegisterPage from "./register/page";
import ForgotPasswordPage from "./forgot-password/page";
import ResetPasswordPage from "./reset-password/page";
import CheckoutPage from "./checkout/page";
import SiteHeader from "./site-header";

const userId = "10000000-0000-4000-8000-000000000001";
const campaignId = "cb7aac04-4ef6-40f0-8eed-6d25d739fb8e";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function makeAuthClient(overrides: {
  signInWithPassword?: ReturnType<typeof vi.fn>;
  signUp?: ReturnType<typeof vi.fn>;
  getSession?: ReturnType<typeof vi.fn>;
  onAuthStateChange?: ReturnType<typeof vi.fn>;
  signOut?: ReturnType<typeof vi.fn>;
  resetPasswordForEmail?: ReturnType<typeof vi.fn>;
  updateUser?: ReturnType<typeof vi.fn>;
} = {}) {
  return {
    auth: {
      signInWithPassword:
        overrides.signInWithPassword ?? vi.fn(),
      signUp: overrides.signUp ?? vi.fn(),
      getSession:
        overrides.getSession ??
        vi.fn().mockResolvedValue({
          data: { session: null },
          error: null,
        }),
      onAuthStateChange:
        overrides.onAuthStateChange ??
        vi.fn(() => ({
          data: { subscription: { unsubscribe: vi.fn() } },
        })),
      signOut: overrides.signOut ?? vi.fn().mockResolvedValue({ error: null }),
      resetPasswordForEmail:
        overrides.resetPasswordForEmail ??
        vi.fn().mockResolvedValue({ error: null }),
      updateUser:
        overrides.updateUser ?? vi.fn().mockResolvedValue({ error: null }),
    },
  };
}

function mockFetch(responses: Array<ReturnType<typeof jsonResponse>>) {
  const fetchMock = vi.fn();
  responses.forEach((response) => fetchMock.mockResolvedValueOnce(response));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("unified authentication and guest donations", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8000");
    vi.stubEnv("NEXT_PUBLIC_PAYPAL_CLIENT_ID", "sandbox-client-id");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "public-test-key");
    mocks.replace.mockReset();
    mocks.refresh.mockReset();
    mocks.authClient = makeAuthClient();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("registers donors only and lets Supabase create the profile", async () => {
    const signUp = vi.fn().mockResolvedValue({
      data: {
        user: { id: userId, identities: [{ id: "identity" }] },
        session: null,
      },
      error: null,
    });
    mocks.authClient = makeAuthClient({ signUp });
    const user = userEvent.setup();
    render(<RegisterPage />);

    await user.type(screen.getByLabelText("Full name"), "Asha Donor");
    await user.type(screen.getByLabelText("Email address"), "asha@example.test");
    await user.type(screen.getByLabelText(/Password/), "StrongPass123");
    await user.type(screen.getByLabelText("Confirm password"), "StrongPass123");
    await user.click(screen.getByRole("button", { name: "Create donor account" }));

    expect((await screen.findByRole("status")).textContent).toContain(
      "Check your email to confirm"
    );
    expect(signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "asha@example.test",
        password: "StrongPass123",
        options: expect.objectContaining({
          data: { full_name: "Asha Donor" },
        }),
      })
    );
    expect(signUp.mock.calls[0][0].options.data).not.toHaveProperty("role");
  });

  it("rejects weak or mismatched registration passwords before signup", async () => {
    const signUp = vi.fn();
    mocks.authClient = makeAuthClient({ signUp });
    const user = userEvent.setup();
    render(<RegisterPage />);

    await user.type(screen.getByLabelText("Full name"), "Asha Donor");
    await user.type(screen.getByLabelText("Email address"), "asha@example.test");
    await user.type(screen.getByLabelText(/Password/), "weak");
    await user.type(screen.getByLabelText("Confirm password"), "different");
    await user.click(screen.getByRole("button", { name: "Create donor account" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "at least 10 characters"
    );
    expect(signUp).not.toHaveBeenCalled();
  });

  it("does not claim duplicate signup succeeded or create a second profile", async () => {
    const signUp = vi.fn().mockResolvedValue({
      data: { user: { id: userId, identities: [] }, session: null },
      error: null,
    });
    mocks.authClient = makeAuthClient({ signUp });
    const user = userEvent.setup();
    render(<RegisterPage />);

    await user.type(screen.getByLabelText("Full name"), "Asha Donor");
    await user.type(screen.getByLabelText("Email address"), "asha@example.test");
    await user.type(screen.getByLabelText(/Password/), "StrongPass123");
    await user.type(screen.getByLabelText("Confirm password"), "StrongPass123");
    await user.click(screen.getByRole("button", { name: "Create donor account" }));

    expect((await screen.findByRole("status")).textContent).toContain(
      "If an account already uses this email"
    );
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("routes a donor based on the verified backend role", async () => {
    const signInWithPassword = vi.fn().mockResolvedValue({
      data: { session: { access_token: "donor-token" } },
      error: null,
    });
    mocks.authClient = makeAuthClient({ signInWithPassword });
    const fetchMock = mockFetch([
      jsonResponse({ user_id: userId, role: "donor" }),
    ]);
    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText("Email address"), "donor@example.test");
    await user.type(screen.getByLabelText(/Password/), "DonorPass123");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/donor/dashboard"));
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      "Bearer donor-token"
    );
  });

  it("routes an allowlisted coordinator by backend role, not the selected role", async () => {
    mocks.authClient = makeAuthClient({
      signInWithPassword: vi.fn().mockResolvedValue({
        data: { session: { access_token: "coordinator-token" } },
        error: null,
      }),
    });
    mockFetch([
      jsonResponse({ user_id: userId, role: "coordinator" }),
    ]);
    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText("Email address"), "coord@example.test");
    await user.type(screen.getByLabelText(/Password/), "CoordinatorPass123");
    await user.click(screen.getByRole("button", { name: /Donor/i }));
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith("/coordinator/review")
    );
  });

  it("shows invalid credentials without calling role authorization", async () => {
    mocks.authClient = makeAuthClient({
      signInWithPassword: vi.fn().mockResolvedValue({
        data: { session: null },
        error: { message: "Invalid login credentials" },
      }),
    });
    const fetchMock = mockFetch([]);
    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText("Email address"), "nope@example.test");
    await user.type(screen.getByLabelText(/Password/), "WrongPass123");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Invalid login credentials"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("signs out an account the backend denies coordinator access to", async () => {
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mocks.authClient = makeAuthClient({
      signInWithPassword: vi.fn().mockResolvedValue({
        data: { session: { access_token: "donor-token" } },
        error: null,
      }),
      signOut,
    });
    mockFetch([
      jsonResponse(
        { detail: "This account is not authorized as a coordinator." },
        403
      ),
    ]);
    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText("Email address"), "user@example.test");
    await user.type(screen.getByLabelText(/Password/), "DonorPass123");
    await user.click(screen.getByRole("button", { name: /Coordinator/i }));
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "not authorized as a coordinator"
    );
    expect(signOut).toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("allows guest checkout with an email and no account token", async () => {
    mocks.authClient = null;
    const fetchMock = mockFetch([
      jsonResponse({
        items: [{ id: campaignId, title: "Flood Relief", location: "Chennai" }],
      }),
      jsonResponse({ id: "GUEST-ORDER" }),
    ]);
    const user = userEvent.setup();
    render(<CheckoutPage />);

    await user.type(screen.getByLabelText("Donor email"), "guest@example.test");
    await user.click(await screen.findByRole("button", { name: "Open PayPal checkout" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "http://localhost:8000/api/paypal/create-order",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            campaignID: campaignId,
            donor_email: "guest@example.test",
          }),
        })
      )
    );
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBeUndefined();
  });

  it("associates a logged-in checkout with its authenticated session", async () => {
    mocks.authClient = makeAuthClient({
      getSession: vi.fn().mockResolvedValue({
        data: {
          session: {
            access_token: "donor-token",
            user: { email: "donor@example.test" },
          },
        },
        error: null,
      }),
    });
    const fetchMock = vi.fn(
      (...args: [RequestInfo | URL, RequestInit?]) => {
        const url = String(args[0]);
        if (url.endsWith("/api/auth/me")) {
          return Promise.resolve(
            jsonResponse({ role: "donor", full_name: "Asha Donor" })
          );
        }
        if (url.endsWith("/api/campaigns")) {
          return Promise.resolve(
            jsonResponse({
              items: [
                { id: campaignId, title: "Flood Relief", location: "Chennai" },
              ],
            })
          );
        }
        return Promise.resolve(jsonResponse({ id: "DONOR-ORDER" }));
      }
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<CheckoutPage />);

    await user.click(await screen.findByRole("button", { name: "Open PayPal checkout" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).endsWith("/api/paypal/create-order")
        )
      ).toBe(true)
    );
    const orderCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith("/api/paypal/create-order")
    );
    expect(new Headers(orderCall?.[1]?.headers).get("Authorization")).toBe(
      "Bearer donor-token"
    );
    expect(JSON.parse(orderCall?.[1]?.body as string)).toEqual({
      campaignID: campaignId,
      donor_email: null,
    });
  });

  it("signs out and redirects to the public landing page", async () => {
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mocks.authClient = makeAuthClient({
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: "coordinator-token" } },
        error: null,
      }),
      signOut,
    });
    mockFetch([
      jsonResponse({ role: "coordinator", full_name: null }),
    ]);
    const user = userEvent.setup();
    render(<SiteHeader />);

    await user.click(await screen.findByRole("button", { name: "Log out" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/"));
    expect(signOut).toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("sends a password recovery request without revealing account existence", async () => {
    const resetPasswordForEmail = vi.fn().mockResolvedValue({ error: null });
    mocks.authClient = makeAuthClient({ resetPasswordForEmail });
    const user = userEvent.setup();
    render(<ForgotPasswordPage />);

    await user.type(screen.getByLabelText("Email address"), "donor@example.test");
    await user.click(screen.getByRole("button", { name: "Send recovery link" }));

    expect((await screen.findByRole("status")).textContent).toContain(
      "If an account is registered"
    );
    expect(resetPasswordForEmail).toHaveBeenCalledWith(
      "donor@example.test",
      { redirectTo: `${window.location.origin}/reset-password` }
    );
  });

  it("updates a password only with an active Supabase recovery session", async () => {
    const updateUser = vi.fn().mockResolvedValue({ error: null });
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mocks.authClient = makeAuthClient({
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: "recovery-token" } },
        error: null,
      }),
      updateUser,
      signOut,
    });
    const user = userEvent.setup();
    render(<ResetPasswordPage />);

    await user.type(screen.getByLabelText("New password"), "NewStrongPass123");
    await user.type(
      screen.getByLabelText("Confirm new password"),
      "NewStrongPass123"
    );
    const updateButton = await screen.findByRole("button", {
      name: "Update password",
    });
    await waitFor(() => expect((updateButton as HTMLButtonElement).disabled).toBe(false));
    await user.click(updateButton);

    await waitFor(() => expect(updateUser).toHaveBeenCalledWith({
      password: "NewStrongPass123",
    }));
    expect(signOut).toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledWith("/login?message=password_updated");
  });
});
