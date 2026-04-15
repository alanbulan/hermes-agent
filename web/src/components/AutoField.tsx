import { Card, Input, InputNumber, Select, Switch, Typography } from "antd";
import type { ChangeEvent } from "react";

const { TextArea } = Input;

function FieldHint({ schema, schemaKey }: { schema: Record<string, unknown>; schemaKey: string }) {
  const keyPath = schemaKey.includes(".") ? schemaKey : "";
  const description = schema.description ? String(schema.description) : "";

  if (!keyPath && !description) return null;

  return (
    <div className="flex flex-col gap-0.5">
      {keyPath && (
        <Typography.Text type="secondary" code className="text-[11px]">
          {schemaKey}
        </Typography.Text>
      )}
      {description && (
        <Typography.Text type="secondary" className="text-xs">
          {description}
        </Typography.Text>
      )}
    </div>
  );
}

export function AutoField({ schemaKey, schema, value, onChange }: AutoFieldProps) {
  const rawLabel = schemaKey.split(".").pop() ?? schemaKey;
  const label = rawLabel.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());

  if (schema.type === "boolean") {
    return (
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Typography.Text strong>{label}</Typography.Text>
          <FieldHint schema={schema} schemaKey={schemaKey} />
        </div>
        <Switch checked={!!value} onChange={onChange} />
      </div>
    );
  }

  if (schema.type === "select") {
    const options = ((schema.options as string[]) ?? []).map((option) => ({
      label: option || "(none)",
      value: option,
    }));

    return (
      <div className="grid gap-2">
        <Typography.Text strong>{label}</Typography.Text>
        <FieldHint schema={schema} schemaKey={schemaKey} />
        <Select
          value={value === undefined || value === null ? undefined : String(value)}
          options={options}
          allowClear
          onChange={(nextValue: string | undefined) => onChange(nextValue ?? "")}
        />
      </div>
    );
  }

  if (schema.type === "number") {
    return (
      <div className="grid gap-2">
        <Typography.Text strong>{label}</Typography.Text>
        <FieldHint schema={schema} schemaKey={schemaKey} />
        <InputNumber
          className="w-full"
          value={value === undefined || value === null || value === "" ? null : Number(value)}
          onChange={(nextValue: number | null) => onChange(nextValue ?? 0)}
        />
      </div>
    );
  }

  if (schema.type === "text") {
    return (
      <div className="grid gap-2">
        <Typography.Text strong>{label}</Typography.Text>
        <FieldHint schema={schema} schemaKey={schemaKey} />
        <TextArea
          autoSize={{ minRows: 4, maxRows: 10 }}
          value={String(value ?? "")}
          onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value)}
        />
      </div>
    );
  }

  if (schema.type === "list") {
    return (
      <div className="grid gap-2">
        <Typography.Text strong>{label}</Typography.Text>
        <FieldHint schema={schema} schemaKey={schemaKey} />
        <Input
          value={Array.isArray(value) ? value.join(", ") : String(value ?? "")}
          onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
            onChange(
              event.target.value
                .split(",")
                .map((item: string) => item.trim())
                .filter(Boolean),
            )
          }
          placeholder="comma-separated values"
        />
      </div>
    );
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const objectValue = value as Record<string, unknown>;

    return (
      <div className="grid gap-2">
        <Typography.Text strong>{label}</Typography.Text>
        <FieldHint schema={schema} schemaKey={schemaKey} />
        <Card size="small">
          <div className="grid gap-3">
            {Object.entries(objectValue).map(([subKey, subValue]) => (
              <div key={subKey} className="grid gap-1">
                <Typography.Text type="secondary" className="text-xs">
                  {subKey}
                </Typography.Text>
                <Input
                  value={String(subValue ?? "")}
                  onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...objectValue, [subKey]: event.target.value })}
                />
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      <Typography.Text strong>{label}</Typography.Text>
      <FieldHint schema={schema} schemaKey={schemaKey} />
      <Input value={String(value ?? "")} onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value)} />
    </div>
  );
}

interface AutoFieldProps {
  schemaKey: string;
  schema: Record<string, unknown>;
  value: unknown;
  onChange: (value: unknown) => void;
}
