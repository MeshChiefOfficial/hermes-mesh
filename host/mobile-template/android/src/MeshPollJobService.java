package __PACKAGE_NAME__;

import android.app.job.JobParameters;
import android.app.job.JobService;

public class MeshPollJobService extends JobService {
    public static final int JOB_ID = 47849;

    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            try {
                MeshSyncService.pollOverviewAndNotify(getApplicationContext());
            } finally {
                jobFinished(params, false);
            }
        }, "hermes-poll-job").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
