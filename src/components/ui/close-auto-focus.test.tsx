// @vitest-environment jsdom
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "./drawer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "./sheet";

interface OverlayProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const OVERLAYS: Record<string, (props: OverlayProps) => React.JSX.Element> = {
  "alert-dialog": (props) => (
    <AlertDialog {...props}>
      <AlertDialogTrigger>Opener</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>Title</AlertDialogTitle>
        <AlertDialogDescription>Description</AlertDialogDescription>
        <button type="button">Inside</button>
      </AlertDialogContent>
    </AlertDialog>
  ),
  dialog: (props) => (
    <Dialog {...props}>
      <DialogTrigger>Opener</DialogTrigger>
      <DialogContent>
        <DialogTitle>Title</DialogTitle>
        <DialogDescription>Description</DialogDescription>
        <button type="button">Inside</button>
      </DialogContent>
    </Dialog>
  ),
  drawer: (props) => (
    <Drawer {...props}>
      <DrawerTrigger>Opener</DrawerTrigger>
      <DrawerContent>
        <DrawerTitle>Title</DrawerTitle>
        <DrawerDescription>Description</DrawerDescription>
        <button type="button">Inside</button>
      </DrawerContent>
    </Drawer>
  ),
  "dropdown-menu": (props) => (
    <DropdownMenu {...props}>
      <DropdownMenuTrigger>Opener</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Inside</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ),
  popover: (props) => (
    <Popover {...props}>
      <PopoverTrigger>Opener</PopoverTrigger>
      <PopoverContent>
        <button type="button">Inside</button>
      </PopoverContent>
    </Popover>
  ),
  sheet: (props) => (
    <Sheet {...props}>
      <SheetTrigger>Opener</SheetTrigger>
      <SheetContent>
        <SheetTitle>Title</SheetTitle>
        <SheetDescription>Description</SheetDescription>
        <button type="button">Inside</button>
      </SheetContent>
    </Sheet>
  ),
};

/** Radix hands focus back in a timer once the overlay unmounts. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

async function openThenClose(
  Overlay: (props: OverlayProps) => React.JSX.Element,
  whileClosing?: () => void
): Promise<void> {
  let close: () => void = () => undefined;
  function Harness(): React.JSX.Element {
    const [open, setOpen] = React.useState(false);
    close = () => setOpen(false);
    return (
      <>
        <input id="elsewhere" />
        <Overlay open={open} onOpenChange={setOpen} />
      </>
    );
  }
  render(<Harness />);
  await userEvent.click(screen.getByText("Opener"));
  await screen.findByText("Inside");
  await act(async () => {
    close();
    await Promise.resolve();
  });
  act(() => whileClosing?.());
  await settle();
  expect(screen.queryByText("Inside")).toBeNull();
}

describe("focus when an overlay closes", () => {
  it.each(Object.entries(OVERLAYS))(
    "%s hands focus back to its trigger",
    async (_name, Overlay) => {
      await openThenClose(Overlay);
      expect(screen.getByText("Opener")).toHaveFocus();
    }
  );

  it.each(Object.entries(OVERLAYS))(
    "%s leaves focus that has moved on",
    async (_name, Overlay) => {
      await openThenClose(Overlay, () =>
        document.getElementById("elsewhere")?.focus()
      );
      expect(document.getElementById("elsewhere")).toHaveFocus();
    }
  );

  it("leaves focus in a dialog that a modal menu's item opened while the menu animates closed", async () => {
    // jsdom runs no animations, so report one per state: Radix then keeps the
    // closing menu mounted until its animation ends.
    const realStyle = window.getComputedStyle.bind(window);
    const spy = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation((element, pseudo) => {
        const style = realStyle(element, pseudo);
        if (element.getAttribute("data-slot") !== "dropdown-menu-content") {
          return style;
        }
        // Radix reads the style once and expects it to stay live.
        return new Proxy(style, {
          get: (target, property): unknown => {
            if (property === "animationName") {
              return `menu-${element.getAttribute("data-state") ?? ""}`;
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      });
    onTestFinished(() => spy.mockRestore());

    function MenuWithDialog(): React.JSX.Element {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger>Opener</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => setOpen(true)}>
                Edit
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Title</DialogTitle>
              <DialogDescription>Description</DialogDescription>
              <Popover>
                <PopoverTrigger>Pick</PopoverTrigger>
                <PopoverContent>
                  <input aria-label="Search" />
                </PopoverContent>
              </Popover>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<MenuWithDialog />);
    await userEvent.click(screen.getByText("Opener"));
    await userEvent.click(await screen.findByText("Edit"));
    await userEvent.click(await screen.findByText("Pick"));
    expect(screen.getByLabelText("Search")).toHaveFocus();

    const menu = document.querySelector("[data-slot=dropdown-menu-content]");
    expect(menu).toHaveAttribute("data-state", "closed");
    act(() => {
      menu?.dispatchEvent(
        Object.assign(new Event("animationend", { bubbles: true }), {
          animationName: "menu-closed",
        })
      );
    });
    await settle();
    expect(
      document.querySelector("[data-slot=dropdown-menu-content]")
    ).toBeNull();
    expect(screen.getByLabelText("Search")).toHaveFocus();
  });

  it("hands focus back after an earlier outside dismissal of a non-modal menu", async () => {
    render(
      <>
        <input aria-label="Elsewhere" />
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>Opener</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Inside</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    );
    await userEvent.click(screen.getByText("Opener"));
    await settle();
    await userEvent.click(screen.getByLabelText("Elsewhere"));
    await settle();
    expect(screen.getByLabelText("Elsewhere")).toHaveFocus();
    await userEvent.click(screen.getByText("Opener"));
    await settle();
    await userEvent.keyboard("{Escape}");
    await settle();
    expect(screen.getByText("Opener")).toHaveFocus();
  });

  it("covers every overlay primitive that hands focus back", () => {
    // Hover cards and tooltips never take focus. Select is excluded because
    // choosing an option only sets a value and its list closes at once.
    const exempt = ["hover-card", "tooltip", "select"];
    const overlays = globSync("*.tsx", { cwd: __dirname })
      .filter((file) => !file.includes(".test."))
      .filter((file) =>
        /<\w+Primitive\.Content\b[^]*?<\/[\w.]*Portal>/.test(
          readFileSync(path.join(__dirname, file), "utf8")
        )
      )
      .map((file) => file.replace(".tsx", ""))
      .filter((name) => !exempt.includes(name))
      .sort();
    expect(overlays).toEqual(Object.keys(OVERLAYS).sort());
  });
});
