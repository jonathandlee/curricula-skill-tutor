import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "../src/components/Modal";
import { ToastRegion } from "../src/components/Toast";

afterEach(() => {
  cleanup();
});

describe("Modal dismissal & accessibility invariants", () => {
  it("renders accessible dialog and closes on Escape key", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="Settings">
        <p>Modal content</p>
      </Modal>,
    );

    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes when clicking backdrop outside dialog", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="New Curriculum">
        <p>Form content</p>
      </Modal>,
    );

    fireEvent.click(screen.getByTestId("modal-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes when clicking the explicit X close button", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="Skill Details" variant="sheet">
        <p>Sheet content</p>
      </Modal>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ToastRegion", () => {
  it("renders status notifications at top-center and supports dismissal", () => {
    const onDismiss = vi.fn();
    render(
      <ToastRegion
        toasts={[{ id: "t1", message: "Settings saved.", tone: "success" }]}
        onDismiss={onDismiss}
      />,
    );

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Settings saved.");
    expect(status.parentElement?.className).toContain("top-16");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(onDismiss).toHaveBeenCalledWith("t1");
  });
});
