export function StartupStatus({ loading, supporting }: {
  loading: string;
  supporting: string;
}) {
  return (
    <div
      className="flex min-h-[71px] w-full flex-col items-center justify-center gap-4 text-center"
      data-testid="startup-status"
    >
      <div
        role="status"
        className="flex h-10 items-center justify-center gap-2 text-sm font-medium text-foreground"
      >
        <Spinner />
        <span>{loading}</span>
      </div>
      <p className="m-0 text-xs leading-[15px] text-muted">{supporting}</p>
    </div>
  );
}

function Spinner() {
  return (
    <img
      src="./assets/startup-spinner.svg"
      width="16"
      height="16"
      alt=""
      className="animate-spin motion-reduce:animate-none"
      aria-hidden="true"
    />
  );
}

export function StartupSplash({ loading }: { loading: string }) {
  return (
    <main
      className="flex h-screen w-full items-center justify-center bg-background text-foreground"
      data-testid="startup-splash"
      aria-busy="true"
    >
      <div className="flex flex-col items-center gap-4 text-center">
        <img
          src="./assets/startup-mark.png"
          width="48"
          height="48"
          className="rounded-[22.5%]"
          alt=""
          aria-hidden="true"
        />
        <div
          role="status"
          className="flex items-center gap-2 text-sm font-medium text-muted"
        >
          <Spinner />
          <span>{loading}</span>
        </div>
      </div>
    </main>
  );
}
