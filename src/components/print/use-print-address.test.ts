import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePrintAddress } from "./use-print-address";

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
}));

const shown = (): string =>
  `${window.location.pathname}${window.location.search}`;

describe("usePrintAddress", () => {
  beforeEach(() => {
    replace.mockReset();
    window.history.replaceState(null, "", "/print");
  });

  it("reloads through the router only when asked", () => {
    const { result } = renderHook(() => usePrintAddress());
    act(() => result.current.writeAddress("/print?skip=GZ", false));
    expect(replace).not.toHaveBeenCalled();
    expect(shown()).toBe("/print?skip=GZ");

    act(() => result.current.writeAddress("/print?from=a", true));
    expect(replace).toHaveBeenCalledWith("/print?from=a", { scroll: false });
  });

  it("keeps a choice made while a reload was pending", () => {
    const { result } = renderHook(() => usePrintAddress());
    act(() => {
      result.current.writeAddress("/print?from=a", true);
      result.current.writeAddress("/print?from=a&skip=GZ", false);
      // The reload lands and puts back the address it started with.
      window.history.replaceState(null, "", "/print?from=a");
    });
    expect(result.current.pending).toBe(false);
    expect(shown()).toBe("/print?from=a&skip=GZ");
  });
});
