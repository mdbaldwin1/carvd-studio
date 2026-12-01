import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { Customer, Provider, Search } from "../../api/admin";
import {
  SupportRecords,
  customerName,
  RecordFields,
  when,
} from "../../components/admin/SupportRecords";
import { Button } from "../../components/ui/button";

type SearchField = "email" | "customerId" | "providerOrderId";
export default function CustomersPage() {
  const [field, setField] = useState<SearchField>("email");
  const [search, setSearch] = useState<Search>();
  const [version, setVersion] = useState(0);
  const labels = {
    email: "Exact email",
    customerId: "Customer ID",
    providerOrderId: "Order ID",
  };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const value = String(fields.get("query"));
    if (!value.trim()) return;
    const suffix = String(fields.get("suffix") ?? "");
    setSearch({
      [field]: field === "providerOrderId" ? value : value.trim(),
      ...(field === "providerOrderId"
        ? { provider: fields.get("provider") as Provider }
        : {}),
      ...(suffix ? { licenseSuffix: suffix } : {}),
    });
    setVersion((n) => n + 1);
  }
  return (
    <>
      <h1>Customers</h1>
      <form
        className="support-search"
        onSubmit={submit}
        autoComplete="off"
        onReset={() => {
          setSearch(undefined);
          setField("email");
          setVersion((n) => n + 1);
        }}
      >
        <label>
          Search by
          <select
            value={field}
            onChange={(event) => setField(event.target.value as SearchField)}
          >
            <option value="email">Exact email</option>
            <option value="customerId">Customer ID</option>
            <option value="providerOrderId">Provider order</option>
          </select>
        </label>
        {field === "providerOrderId" && (
          <label>
            Provider
            <select name="provider">
              <option value="lemonsqueezy">Lemon Squeezy</option>
              <option value="stripe">Stripe</option>
              <option value="manual">Manual</option>
            </select>
          </label>
        )}
        <label>
          {labels[field]}
          <input
            key={field}
            name="query"
            type={field === "email" ? "email" : "text"}
            required
            maxLength={
              field === "email" ? 254 : field === "customerId" ? 36 : 256
            }
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label>
          License suffix (optional)
          <input
            name="suffix"
            minLength={4}
            maxLength={4}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <div className="support-buttons">
          <Button type="submit">Search</Button>
          <Button type="reset" variant="outline">
            Clear search
          </Button>
        </div>
      </form>
      <SupportRecords<Customer>
        key={version}
        title={search ? "Search results" : "Customer directory"}
        path="/v1/admin/customers"
        search={search}
        empty={search ? "No matching customers." : "No customers."}
      >
        {(customer) => (
          <>
            <Link to={"/admin/customers/" + customer.id}>
              {customerName(customer.displayName) || "View customer"}
            </Link>
            <RecordFields
              fields={[
                ["Customer ID", customer.id],
                ["Created", when(customer.createdAt)],
              ]}
            />
          </>
        )}
      </SupportRecords>
    </>
  );
}
