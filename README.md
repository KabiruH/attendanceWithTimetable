# Attendance and Timetable Management System (TAMS)

A comprehensive web-based platform built with Next.js, TypeScript, Prisma, and SQL Server, designed to streamline employee attendance management and academic timetable scheduling for technical and vocational institutions.

TAMS combines automated timetable generation, GPS-based attendance tracking, biometric verification, and administrative reporting into a centralized platform. It helps institutions reduce administrative workload, improve attendance accountability, and simplify semester timetable planning.

## Features

### 1. Automated Timetable Management

Designed to simplify the complex process of creating and managing academic timetables in technical and vocational institutions.

- Automated semester timetable generation.
- Scheduling based on trainers, classes, subjects, and available classrooms.
- Scheduling conflict detection and prevention.
- Room and trainer eligibility validation.
- Multiple timetable draft generation for review and comparison.
- Timetable previews before finalization.
- Reduced manual effort in preparing semester schedules.
- Improved resource allocation and classroom utilization.

### 2. Attendance Management

- GPS-based geofencing for location-based attendance verification.
- Employee check-in and check-out functionality.
- Biometric attendance verification.
- Support for biometric registration on Android, iOS, and Windows.
- Automatic attendance status tracking.
- Attendance history and monthly summaries.

### 3. Authentication and Access Control

- Secure login and registration system.
- Role-based access control (Admin and Employee).
- Password change functionality.
- JWT-based authentication.
- Protected application routes and API endpoints.

### 4. Employee Features

- Check-in and check-out functionality.
- Biometric check-in and check-out.
- View personal attendance history.
- Monthly attendance overview.
- Weekly working hours visualization.
- Personal profile management.

### 5. Administrative Features

- View and manage employee attendance records.
- Real-time attendance monitoring.
- Generate employee attendance reports.
- Export attendance data to CSV.
- Administrative dashboard with attendance statistics.
- Manage institutional attendance operations.

### 6. Dashboard Analytics

- Present, Late, and Absent statistics.
- Monthly attendance charts.
- Weekly working hours tracking.
- Attendance rate calculations.
- Centralized attendance reporting and insights.

## Technology Stack

- **Frontend:** Next.js 15, TypeScript, React
- **UI Components:** shadcn/ui
- **Backend:** Next.js API Routes
- **Database:** SQL Server
- **ORM:** Prisma
- **Authentication:** JWT (jose)
- **Charts:** Recharts
- **Styling:** Tailwind CSS
- **Mobile Attendance:** React Native / Expo
- **Location Verification:** GPS Geofencing
- **Biometric Verification:** Device biometric authentication

## Prerequisites

- Node.js 18.x or higher
- SQL Server
- npm or yarn

## Installation

1. Clone the repository:

```bash
git clone https://github.com/KabiruH/attendance_project.git
cd employee-attendance-system
```

2. Install dependencies:

```bash
npm install
```

3. Set up environment variables:

Create a `.env` file in the project root:

```env
DATABASE_URL="sqlserver://server:port;database=ATTENDANCEDB;user=username;password=password;trustServerCertificate=true"
JWT_SECRET="your-jwt-secret"
```

4. Run Prisma migrations:

```bash
npx prisma migrate dev
```

5. Start the development server:

```bash
npm run dev
```

The application will be available at `http://localhost:3000`.

## Security Features

- Password hashing with bcrypt.
- JWT-based authentication.
- GPS geofencing for location-based attendance verification.
- Role-based access control.
- Protected API routes.
- Input validation and sanitization.

## Use Cases

TAMS is designed to support technical and vocational institutions that need to coordinate academic scheduling and institutional attendance.

Key use cases include:

- Preparing semester timetables without manual scheduling conflicts.
- Coordinating trainers, classes, subjects, and classrooms.
- Monitoring staff attendance through GPS and biometric verification.
- Improving institutional accountability through centralized attendance records.
- Generating attendance reports for administrative decision-making.

## Contributing

1. Fork the repository.
2. Create a new branch.
3. Make your changes.
4. Submit a pull request.

## License

Copyright © Optimum Limited.

## Support

For support, please contact the email address provided in the repository profile.

## Acknowledgments

- [shadcn/ui](https://ui.shadcn.com/) – UI components.
- [Recharts](https://recharts.org/) – Data visualization.
- [Prisma](https://www.prisma.io/) – Database ORM.
- [Next.js](https://nextjs.org/) – Application framework.
