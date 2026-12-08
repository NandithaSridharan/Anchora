# Anchora — AI-Powered Disaster Relief Coordination Platform

**Connecting disaster-affected communities with resources, donors, and coordinated relief operations.**

Anchora is a disaster relief coordination platform designed to streamline the process of submitting relief requests, managing donations, prioritizing urgent needs, and coordinating resource fulfilment.

The platform brings donors, relief applicants, and coordinators together through a centralized system, with AI-assisted decision support to support transparent and efficient resource allocation.

---

## Key Features

### Relief Request Management
- Submit and manage disaster relief requests.
- Capture request details and affected-community requirements.
- Track request progress through the coordination workflow.

### AI-Assisted Prioritization
- Evaluate relief requests using structured prioritization criteria.
- Support coordinators in identifying urgent requirements.
- Provide a foundation for explainable and transparent decision support.

### Donation Management
- Browse active relief campaigns.
- Contribute to disaster relief campaigns.
- Integrate PayPal for payment processing.

### Coordinator Dashboard
- Review incoming relief requests.
- Manage request review and fulfilment workflows.
- Coordinate approved requests and resource allocation.

### Analytics and Data Exploration
- Interactive data exploration using AG Grid and AG Studio.
- Support operational visibility into relief activities and coordination data.

---

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | Next.js, React, TypeScript |
| Styling | Tailwind CSS |
| Backend | Python, FastAPI |
| Database | Supabase, PostgreSQL |
| Authentication | Supabase Auth |
| Payments | PayPal Developer Sandbox |
| Data Grid | AG Grid |
| Analytics | AG Studio |
| Testing | Pytest, Vitest |

---

## Architecture

```text
                 ┌──────────────────────┐
                 │      Next.js         │
                 │   Frontend (React)   │
                 └──────────┬───────────┘
                            │
                            ▼
                 ┌──────────────────────┐
                 │      FastAPI         │
                 │     Backend API      │
                 └──────────┬───────────┘
                            │
                  ┌─────────┴─────────┐
                  ▼                   ▼
          ┌──────────────┐    ┌────────────────┐
          │  Supabase    │    │ PayPal Sandbox │
          │ PostgreSQL   │    │   Payments     │
          │ Auth & Data  │    │                │
          └──────────────┘    └────────────────┘
```

---

## Project Structure

```text
anchora/
│
├── apps/
│   └── web/                   # Next.js frontend
│       ├── src/
│       │   └── app/           # Application routes and pages
│       ├── public/
│       └── package.json
│
├── services/
│   └── ai-api/                # FastAPI backend
│       ├── migrations/        # Database migrations
│       ├── seeds/             # Development seed data
│       ├── tests/             # Backend tests
│       ├── main.py
│       ├── allocation.py
│       └── prioritization.py
│
├── supabase/                  # Supabase configuration
│
├── README.md
├── package.json
└── package-lock.json
```

---

## Getting Started

### Prerequisites

Make sure you have the following installed:

- Node.js and npm
- Python 3.11+
- Git
- A Supabase project
- A PayPal Developer Sandbox account (for testing payments)

### 1. Clone the Repository

```bash
git clone https://github.com/YOUR_USERNAME/anchora.git
cd anchora
```

### 2. Frontend Setup

```bash
cd apps/web
npm install
```

Configure the required environment variables for the frontend, including your Supabase and PayPal Sandbox configuration.

Start the development server:

```bash
npm run dev
```

The frontend will be available at:

```text
http://localhost:3000
```

### 3. Backend Setup

Open another terminal:

```bash
cd services/ai-api
```

Create and activate a virtual environment.

**Windows:**

```cmd
python -m venv .venv
.venv\Scripts\activate
```

**macOS/Linux:**

```bash
python -m venv .venv
source .venv/bin/activate
```

Install dependencies:

```bash
pip install -r requirements.txt
```

Configure the backend environment variables required by the application.

Start the FastAPI server:

```bash
uvicorn main:app --reload --port 8000
```

API documentation:

```text
http://localhost:8000/docs
```

### 4. Database Configuration

1. Create a Supabase project.
2. Configure the required Supabase environment variables.
3. Review the SQL migration files in `services/ai-api/migrations/`.
4. Apply the required migrations to your database in the correct order.

Do not commit environment files, service-role keys, or other credentials.

---

## Payment Integration

Anchora integrates PayPal for donation processing.

The current payment integration uses the **PayPal Developer Sandbox** for demonstration and testing.

- Test payment creation and capture workflows.
- Verify payment status through the backend.
- Store completed payment records in Supabase.

**Note:** Sandbox transactions are simulated and do not represent real financial contributions.

---

## Testing

Backend tests:

```bash
cd services/ai-api
pytest
```

Frontend tests:

```bash
cd apps/web
npm test
```

Refer to the respective package and test configurations for available scripts.

---

## Security

- Keep API credentials and environment variables out of version control.
- Never expose Supabase service-role keys in frontend code.
- Use server-side validation for sensitive operations.
- Use sandbox credentials for payment testing.

---

## Roadmap

Planned areas of development include:

- Explainable AI for transparent relief-request prioritization.
- Evidence verification to improve the reliability of submitted requests.
- AI-assisted coordination and negotiation workflows.
- Enhanced analytics for resource allocation and fulfilment.
- Improved tracking and accountability across relief operations.

---

## Project Status

Anchora is an actively developed project. The repository contains the current application implementation, with additional AI capabilities and workflow enhancements planned.

---

## Contributing

Contributions, suggestions, and feedback are welcome.

1. Fork the repository.
2. Create a feature branch.
3. Commit your changes.
4. Open a pull request describing your contribution.

---

## License

A license has not yet been specified. All rights are reserved unless a license is added to this repository.

---

**Anchora — Making disaster relief more coordinated, transparent, and responsive.**
